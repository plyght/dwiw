__dwiw_cli() {
    if [[ -n "${DWIW_SCRIPT:-}" ]]; then
        command "$DWIW_EXEC" "$DWIW_SCRIPT" "$@"
    else
        command "$DWIW_EXEC" "$@"
    fi
}

__dwiw_record_history() {
    if (( $+functions[_atuin_preexec] && $+functions[_atuin_precmd] )) && [[ -z ${ATUIN_HISTORY_ID:-} ]]; then
        _atuin_preexec "$1"
        _atuin_precmd
    fi
}

__dwiw_should_route_resolved() {
    local line=$1
    local first=$2
    case $first in
        at|clear|date|diff|file|find|free|grep|head|history|install|join|kill|last|less|look|make|more|open|patch|read|say|screen|script|set|sleep|sort|split|test|time|top|touch|type|watch|which|who|what|why|how|where|when|yes) ;;
        *) return 1 ;;
    esac
    local rest=${line#"$first"}
    rest=${rest#"${rest%%[![:space:]]*}"}
    if [[ -z $rest ]]; then
        return 1
    fi
    local second=${rest%%[[:space:]]*}
    case $second in
        -*|/*|./*|../*|'~'*|\"*|\'*|*.*)
            return 1
            ;;
    esac
    case $rest in
        *' -'*|*' /'*|*' ./'*|*' ../'*|*\'*|*\"*)
            return 1
            ;;
    esac
    if [[ $line == 'who am i' ]]; then
        return 1
    fi
    return 0
}

__dwiw_on_enter() {
    emulate -L zsh
    local line=$BUFFER
    if [[ -z ${line//[[:space:]]/} ]]; then
        zle accept-line
        return
    fi
    if [[ $line == *$'\n'* ]]; then
        zle accept-line
        return
    fi
    local -a words
    words=(${(z)line})
    local first=$words[1]
    case $first in
        for|while|until|if|then|elif|else|fi|do|done|case|esac|function|select|repeat|coproc|return|break|continue|'{'|'}'|'!'|'('*|'[['*)
            zle accept-line
            return
            ;;
    esac
    if command -v -- "$first" >/dev/null 2>&1 && ! __dwiw_should_route_resolved "$line" "$first"; then
        zle accept-line
        return
    fi
    local out
    out=$(__dwiw_cli route -- "$line" 2>/dev/null)
    if [[ -z $out ]]; then
        zle accept-line
        return
    fi
    local kind=${out%%$'\n'*}
    local norm=
    [[ $out == *$'\n'* ]] && norm=${out#*$'\n'}
    case $kind in
        intent)
            __dwiw_record_history "$line"
            BUFFER=
            CURSOR=0
            zle redisplay
            print
            local res verb cmd
            res=$(__dwiw_cli ask --cwd "$PWD" -- "$norm")
            verb=${res%%$'\n'*}
            cmd=
            [[ $res == *$'\n'* ]] && cmd=${res#*$'\n'}
            if [[ $verb == EDIT && -n ${cmd//[[:space:]]/} ]]; then
                BUFFER=$cmd
                CURSOR=${#BUFFER}
                zle reset-prompt
            elif [[ $verb == RUN && -n ${cmd//[[:space:]]/} ]]; then
                BUFFER=$cmd
                CURSOR=${#BUFFER}
                zle accept-line
            else
                zle reset-prompt
            fi
            ;;
        command)
            if [[ -n $norm && $norm != $line ]]; then
                BUFFER=$norm
                CURSOR=${#BUFFER}
            fi
            zle accept-line
            ;;
        *)
            zle accept-line
            ;;
    esac
}

zle -N __dwiw_on_enter

__dwiw_precmd() {
    local code=$?
    printf '\e]133;D;%s\a' $code
    printf '\e]133;A\a'
}

__dwiw_preexec() {
    printf '\e]133;C\a'
}

autoload -Uz add-zsh-hook 2>/dev/null
if (( $+functions[add-zsh-hook] )); then
    add-zsh-hook precmd __dwiw_precmd
    add-zsh-hook preexec __dwiw_preexec
else
    precmd_functions+=(__dwiw_precmd)
    preexec_functions+=(__dwiw_preexec)
fi

if [[ $PS1 != *'133;B'* ]]; then
    PS1="$PS1"$'%{\e]133;B\a%}'
fi

bindkey '^M' __dwiw_on_enter
bindkey '^J' __dwiw_on_enter
