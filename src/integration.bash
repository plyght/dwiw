__dwiw_cli() {
    if [ -n "${DWIW_SCRIPT:-}" ]; then
        command "$DWIW_EXEC" "$DWIW_SCRIPT" "$@"
    else
        command "$DWIW_EXEC" "$@"
    fi
}

__dwiw_record_history() {
    if type -t _atuin_preexec >/dev/null &&
        type -t _atuin_precmd >/dev/null &&
        [ -z "${ATUIN_HISTORY_ID:-}" ]; then
        _atuin_preexec "$1"
        _atuin_precmd
    fi
}

__dwiw_accept() { bind '"\C-j": accept-line' 2>/dev/null; }
__dwiw_hold() { bind '"\C-j": abort' 2>/dev/null; }

__dwiw_should_route_resolved() {
    local line=$1
    local first=$2
    case $first in
        at | clear | date | diff | file | find | free | grep | head | history | install | join | kill | last | less | look | make | more | open | patch | read | say | screen | script | set | sleep | sort | split | test | time | top | touch | type | watch | which | who | what | why | how | where | when | yes) ;;
        *) return 1 ;;
    esac
    local rest=${line#"$first"}
    rest=${rest#"${rest%%[![:space:]]*}"}
    if [ -z "$rest" ]; then
        return 1
    fi
    local second=${rest%%[[:space:]]*}
    case $second in
        -* | /* | ./* | ../* | '~'* | \"* | \'* | *.*)
            return 1
            ;;
    esac
    case $rest in
        *' -'* | *' /'* | *' ./'* | *' ../'* | *\'* | *\"*)
            return 1
            ;;
    esac
    if [ "$line" = "who am i" ]; then
        return 1
    fi
    return 0
}

__dwiw_precmd() {
    local code=$?
    printf '\e]133;D;%s\a' "$code"
    __dwiw_ran=0
    __dwiw_fresh=1
    __dwiw_accept
    printf '\e]133;A\a'
    return 0
}

__dwiw_preexec() {
    if [ -n "$COMP_LINE" ]; then
        return 0
    fi
    case $BASH_COMMAND in
        __dwiw_precmd* | __dwiw_on_enter*)
            return 0
            ;;
    esac
    if [ "$__dwiw_ran" = 1 ]; then
        return 0
    fi
    __dwiw_ran=1
    printf '\e]133;C\a'
    return 0
}

__dwiw_ran=0
__dwiw_fresh=1

if [ -z "$(trap -p DEBUG)" ]; then
    trap '__dwiw_preexec' DEBUG
fi

if [ "${BASH_VERSINFO[0]}" -ge 5 ] &&
    declare -p PROMPT_COMMAND 2>/dev/null | command grep -q '^declare -[a-zA-Z]*a'; then
    PROMPT_COMMAND=(__dwiw_precmd "${PROMPT_COMMAND[@]}")
else
    PROMPT_COMMAND="__dwiw_precmd${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
fi

case $PS1 in
    *'133;B'*) ;;
    *) PS1="$PS1\[\e]133;B\a\]" ;;
esac

__dwiw_on_enter() {
    __dwiw_accept
    local fresh=$__dwiw_fresh
    __dwiw_fresh=0
    if [ "$fresh" != 1 ]; then
        return 0
    fi
    local line=$READLINE_LINE
    if [ -z "${line//[[:space:]]/}" ]; then
        return 0
    fi
    case $line in
        *$'\n'*)
            return 0
            ;;
    esac
    local trimmed=${line#"${line%%[![:space:]]*}"}
    local first=${trimmed%%[[:space:]]*}
    case $first in
        for | while | until | if | then | elif | else | fi | do | done | case | esac | function | select | coproc | return | break | continue | '{' | '}' | '!' | '('* | '[['*)
            return 0
            ;;
    esac
    if type -t -- "$first" >/dev/null && ! __dwiw_should_route_resolved "$trimmed" "$first"; then
        return 0
    fi
    local out
    out=$(__dwiw_cli route -- "$line" 2>/dev/null) || return 0
    if [ -z "$out" ]; then
        return 0
    fi
    local kind=${out%%$'\n'*}
    local norm=
    case $out in
        *$'\n'*) norm=${out#*$'\n'} ;;
    esac
    case $kind in
        intent)
            __dwiw_record_history "$line"
            READLINE_LINE=
            READLINE_POINT=0
            printf '\n'
            local res verb cmd
            res=$(__dwiw_cli ask --cwd "$PWD" -- "$norm")
            verb=${res%%$'\n'*}
            cmd=
            case $res in
                *$'\n'*) cmd=${res#*$'\n'} ;;
            esac
            if [ "$verb" = EDIT ] && [ -n "${cmd//[[:space:]]/}" ]; then
                READLINE_LINE=$cmd
                READLINE_POINT=${#READLINE_LINE}
                history -s "$cmd"
                __dwiw_fresh=1
                __dwiw_hold
            elif [ "$verb" = RUN ] && [ -n "${cmd//[[:space:]]/}" ]; then
                READLINE_LINE=$cmd
                READLINE_POINT=${#READLINE_LINE}
            fi
            ;;
        command)
            if [ -n "$norm" ] && [ "$norm" != "$line" ]; then
                READLINE_LINE=$norm
                READLINE_POINT=${#READLINE_LINE}
            fi
            ;;
    esac
    return 0
}

if [ "${BASH_VERSINFO[0]}" -ge 4 ]; then
    bind -x '"\C-x\C-d": __dwiw_on_enter' 2>/dev/null
    bind '"\C-m": "\C-x\C-d\C-j"' 2>/dev/null
    bind '"\C-j": accept-line' 2>/dev/null
fi
