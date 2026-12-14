# Deterministic shell startup for background-managed Herdr servers.

startup_file="${${(%):-%N}:t}"

case "$startup_file" in
  .zshenv)
    export SHELL="${SHELL:-/bin/zsh}"
    export LANG="${LANG:-C.UTF-8}"
    export PATH="$HOME/bin:$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.bun/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    ;;
  .zprofile)
    export PATH="$HOME/bin:$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.bun/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    ;;
  .zshrc)
    export CLAUDE_CODE_NO_FLICKER=1
    [[ -r "$HOME/.config/remote-code/shell.env" ]] && source "$HOME/.config/remote-code/shell.env"
    PROMPT='%n@%m %1~ %# '
    ;;
esac

unset startup_file
