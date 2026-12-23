// "completion": what makes the Tab key complete these commands. The script holds the words, so
// completing starts nothing and asks the server nothing.
import { basename } from 'node:path';
import { GROUPS } from './help.js';

const SHELLS = ['bash', 'zsh', 'fish'];
const AREAS = ['briefing', 'profile', 'sleep', 'workouts', 'readings', 'events', 'sources'];
const PERIOD = ['days=', 'from=', 'to='];

export default function commands(h) {
  // What can follow a command. Apps come from the list "connect" uses.
  const after = async () => {
    const { APPS } = await import('../public/agents.js');
    return {
      help: [...h.names(), '--all'],
      completion: SHELLS,
      connect: [...APPS.map((a) => a.id), 'fitbit'],
      fetch: ['fitbit'],
      disconnect: ['fitbit'],
      'key-links': ['on', 'off'],
      retention: ['forever', '--apply', '--yes'],
      profile: ['edit', 'set', 'birth_year=', 'max_hr=', 'exercise_minutes_from='],
      targets: ['sleep_hours=', 'steps=', 'aerobic_min_week=', 'strength_days_week='],
      sleep: PERIOD,
      workouts: ['stats', '--details', ...PERIOD],
      metrics: ['steps', 'exercise_min', 'resting_hr', 'hrv', 'vo2max', 'weight', 'bucket=', 'source=', ...PERIOD],
      events: ['meal', 'menstrual_cycle', ...PERIOD],
      agent: ['--areas=', '--write='],
      allow: AREAS,
      pair: ['--wait'],
      open: ['--print'],
      activity: ['--all'],
      memories: ['--all'],
      rotate: ['--tokens'],
      export: ['--raw'],
      prefer: ['--reset'],
      erase: ['--yes'],
      replay: ['--since=', '--until=', '--yes'],
    };
  };
  // Files are completed after these.
  const FILES = ['import', 'export', 'backup'];
  const about = new Map(GROUPS.flatMap(([, list]) => list));

  const scripts = {
    // Both take over what "node" completes with, and leave everything but "node hale" to it.
    bash: (names, next) => `# Olna in bash. Add this line to ~/.bashrc:
#   eval "$(node '${h.root}/hale.js' completion bash)"
_olna() {
  local cur=\${COMP_WORDS[COMP_CWORD]} at=1 words
  [[ \${COMP_WORDS[0]##*/} == node ]] && at=2
  if (( at == 2 )) && ! [[ \${COMP_WORDS[1]} =~ ^(.*/)?hale(\\.js)?$ && COMP_CWORD -ge 2 ]]; then
    COMPREPLY=()
    return
  fi
  if (( COMP_CWORD == at )); then
    words="${names.join(' ')}"
  else
    case \${COMP_WORDS[at]} in
${Object.entries(next).map(([name, list]) => `      ${name}) words="${list.join(' ')}" ;;`).join('\n')}
      ${FILES.join('|')}) COMPREPLY=(); return ;;
    esac
    words="$words --json --help"
  fi
  COMPREPLY=($(compgen -W "$words" -- "$cur"))
  [[ \${COMPREPLY[0]} == *= ]] && compopt -o nospace 2>/dev/null
  return 0
}
complete -o default -F _olna node hale`,

    zsh: (names, next) => `# Olna in zsh. Add this line to ~/.zshrc, below the one with compinit:
#   eval "$(node '${h.root}/hale.js' completion zsh)"
_olna() {
  local at=2
  if [[ \${words[1]:t} == node ]]; then
    if (( CURRENT < 3 )) || [[ \${words[2]:t} != (hale|hale.js) ]]; then
      if (( $+functions[_node] )); then _node "$@"; else _files; fi
      return
    fi
    at=3
  fi
  local -a list
  if (( CURRENT == at )); then
    list=(
${names.map((n) => `      '${n}:${(about.get(n) ?? '').replaceAll("'", "'\\''")}'`).join('\n')}
    )
    _describe 'command' list
    return
  fi
  case \${words[at]} in
${Object.entries(next).map(([name, list]) => `    ${name}) list=(${list.join(' ')}) ;;`).join('\n')}
    ${FILES.join('|')}) _files; return ;;
  esac
  compadd -S '' -- \${(M)list:#*=}
  compadd -- \${list:#*=} --json --help
}
(( $+functions[compdef] )) || { autoload -Uz compinit && compinit; }
compdef _olna node hale`,

    fish: (names, next) => {
      const quote = (text) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
      const lines = [];
      for (const [program, test] of [['node', '__olna_node'], ['hale', 'true']]) {
        const none = `${test}; and not __olna_after`;
        for (const n of names) lines.push(`complete -c ${program} -n ${quote(none)} -f -a ${quote(n)} -d ${quote(about.get(n) ?? '')}`);
        for (const [name, list] of Object.entries(next)) lines.push(`complete -c ${program} -n ${quote(`${test}; and __olna_after ${name}`)} -f -a ${quote(list.join(' '))}`);
        lines.push(`complete -c ${program} -n ${quote(`${test}; and __olna_after`)} -a '--json --help'`);
      }
      return `# Olna in fish. Run this once:
#   node "${h.root}/hale.js" completion fish > ~/.config/fish/completions/hale.fish
#   echo 'source ~/.config/fish/completions/hale.fish' >> ~/.config/fish/config.fish
function __olna_node
  set -l words (commandline -opc)
  test (count $words) -ge 2; and string match -qr '^(.*/)?hale(\\.js)?$' -- $words[2]
end
# Whether a command was given already: this one, or any.
function __olna_after
  set -l words (commandline -opc)
  set -l at 2
  string match -qr '(^|/)node$' -- $words[1]; and set at 3
  test (count $words) -ge $at; or return 1
  test (count $argv) -eq 0; or test "$words[$at]" = "$argv[1]"
end
${lines.join('\n')}`;
    },
  };

  return {
    usage: `  completion [bash|zsh|fish]  print the script that lets the Tab key complete these commands,
                              for the shell you use or the one you name. The first lines of
                              it say where to put it`,
    commands: {
      async completion() {
        const shell = h.rest[0] ?? basename(process.env.SHELL || '');
        if (!SHELLS.includes(shell)) h.fail(`${h.rest[0] ? `There is no completion for "${shell}".` : 'Which shell do you use?'} Choose one of: ${SHELLS.join(', ')}. For example: node hale completion zsh`);
        const names = [...about.keys()];
        const next = await after();
        if (h.asJson) return console.log(JSON.stringify({ commands: names, after: next }));
        console.log(scripts[shell](names, next));
      },
    },
  };
}
