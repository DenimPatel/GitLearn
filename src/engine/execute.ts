import { produce, setAutoFreeze } from 'immer';
import { GitError, E } from './errors';
import { lookup, allCommands, type CommandSpec } from './registry';
import { parseArgs } from './parseArgs';
import { tokenize } from './tokenize';
import type { CommandResult, EngineEvent, World } from './types';
import './commands';

// Worlds are snapshotted and compared; freezing them keeps that honest.
setAutoFreeze(true);

/** IMP-029/028: hard limits so a pasted megabyte or a cyclic alias cannot
 *  hang or crash the tab. Generous vs. anything a lesson needs. */
export const MAX_COMMAND_CHARS = 4000;
export const MAX_ARGV = 200;
const MAX_ALIAS_DEPTH = 10;

const quoteArg = (a: string): string =>
  /^[A-Za-z0-9_@%+=:,./~^*-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;

function helpText(spec: CommandSpec): string[] {
  const lines = [`usage: ${spec.syntax}`, '', spec.summary];
  if (spec.flags.length) {
    lines.push('', 'options:');
    for (const f of spec.flags) {
      const name = f.long ? `--${f.long}` : `-${f.short}`;
      const short = f.long && f.short ? `, -${f.short}` : '';
      const arg = f.arg === 'required' ? ' <value>' : f.arg === 'optional' ? ' [<value>]' : '';
      lines.push(`    ${name}${short}${arg}`);
    }
  }
  return lines;
}

function friendlyError(err: Error): { lines: string[]; code: number } {
  const msg = err.message;
  if (msg === 'unterminated-quote') {
    return { lines: ['error: unterminated quote — close it with a matching \' or "'], code: 1 };
  }
  if (msg.startsWith('not a commit:')) {
    return { lines: [`fatal: ${msg.slice('not a commit: '.length).trim()} is not a commit (try 'git cat-file -p <oid>' to inspect it)`], code: 128 };
  }
  if (msg.startsWith('not a tree:') || msg.startsWith('not a blob:')) {
    return { lines: [`fatal: ${msg.replace(/^(not a \w+): /, '')} is not a ${msg.split(':')[0].replace('not a ', '')} object`], code: 128 };
  }
  if (msg.startsWith('mainline parent')) {
    return { lines: [`fatal: ${msg} — use -m <n> with a parent number the commit actually has`], code: 128 };
  }
  if (msg.startsWith('path-reserved:')) {
    return { lines: [`fatal: '${msg.slice('path-reserved:'.length)}' is not a usable path here ('__proto__', 'constructor' and 'prototype' are reserved names)`], code: 1 };
  }
  if (msg.startsWith('path-escapes:')) {
    return { lines: [`${msg.slice('path-escapes:'.length)}: path escapes the project directory`], code: 1 };
  }
  if (msg.startsWith('path-conflict:')) {
    return { lines: [`fatal: '${msg.slice('path-conflict:'.length)}' conflicts with an existing file or directory`], code: 1 };
  }
  return { lines: [`internal error: ${msg}`], code: 1 };
}

/**
 * The single entry point into the engine.
 *
 * A handler mutates an immer draft and may throw a GitError at any point. When
 * it does, the draft is discarded entirely and the original world is returned,
 * so every command is atomic even if it fails halfway through.
 */
export function execute(world: World, command: string): CommandResult {
  return executeInner(world, command, 0);
}

function executeInner(world: World, command: string, aliasDepth: number): CommandResult {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const events: EngineEvent[] = [];
  let exitCode = 0;

  const trimmed = command.trim();
  if (!trimmed) return { world, command, stdout, stderr, exitCode, events };

  if (trimmed.length > MAX_COMMAND_CHARS) {
    return { world, command, stdout, stderr: [`error: command too long (max ${MAX_COMMAND_CHARS} characters)`], exitCode: 1, events };
  }

  const out = {
    line: (...s: string[]) => stdout.push(...s),
    err: (...s: string[]) => stderr.push(...s),
    event: (e: EngineEvent) => events.push(e),
    exit: (code: number) => { exitCode = code; },
  };

  try {
    const { argv, redirect } = tokenize(trimmed);
    if (argv.length > MAX_ARGV) throw E.shell(`error: too many arguments (max ${MAX_ARGV})`);
    const isGit = argv[0] === 'git';
    const namespace = isGit ? 'git' : 'shell';
    const name = isGit ? argv[1] : argv[0];
    if (isGit && !name) {
      throw new GitError(['usage: git <command> [<args>]', "See 'git help' for a list of commands."], 1, [
        "hint: try 'git help', 'git --version', or the All commands list in the terminal header.",
      ], 'usage');
    }

    // IMP-034: git --version / git help / git <cmd> -h, like real git.
    if (isGit && (name === '--version' || name === '-version')) {
      out.line('git version 2.43.0 (GitLearn simulator)');
      return { world, command, stdout, stderr, exitCode, events };
    }
    if (isGit && (name === 'help' || name === '--help' || name === '-h')) {
      const topic = argv[2];
      if (!topic) {
        out.line('usage: git help <command>', '', 'available commands (type `git help <name>` for detail):');
        for (const c of allCommands('git')) out.line(`  ${c.name.padEnd(14)} ${c.summary}`);
        out.line('', 'shell commands:', `  ${allCommands('shell').map((c) => c.name).join('  ')}`);
      } else {
        const topicSpec = lookup('git', topic) ?? lookup('shell', topic);
        if (!topicSpec) throw E.unknownCommand(topic);
        out.line(...helpText(topicSpec));
      }
      return { world, command, stdout, stderr, exitCode, events };
    }

    const spec = lookup(namespace, name ?? '');
    const rest = isGit ? argv.slice(2) : argv.slice(1);

    if (!spec) {
      // A git alias is just a config key. Expanding it here keeps `git st`
      // honest rather than a lie the tutorial only describes.
      if (isGit && name) {
        const alias = world.local.config[`alias.${name}`];
        if (alias) {
          if (aliasDepth >= MAX_ALIAS_DEPTH) {
            throw E.shell(`fatal: alias expansion loop detected at 'git ${name}' — aliases may not call themselves (directly or indirectly)`);
          }
          if (alias.startsWith('!')) {
            // Shell alias, git's own convention: `!ls -la` runs the shell.
            return executeInner(world, [alias.slice(1), ...rest.map(quoteArg)].join(' '), aliasDepth + 1);
          }
          const aliasArgv = tokenize(alias).argv;
          return executeInner(world, ['git', ...aliasArgv, ...rest.map(quoteArg)].join(' '), aliasDepth + 1);
        }
      }
      throw isGit ? E.unknownCommand(name!) : E.shell(`${name}: command not found`);
    }

    if (isGit && (rest[0] === '-h' || rest[0] === '--help')) {
      out.line(...helpText(spec));
      return { world, command, stdout, stderr, exitCode, events };
    }

    const args = parseArgs(spec.name, rest, spec.flags, trimmed);
    if (redirect) args.flags['__redirect'] = [redirect.op, redirect.path];

    // IMP-150: read-only commands skip the immer draft entirely. The handler
    // receives a shallow world copy (nested state shared and treated as
    // immutable by contract of `readonly`); history is appended shallowly.
    if (spec.readonly && !redirect) {
      const w: World = { ...world, history: [...world.history.slice(-999), trimmed] };
      spec.handler({ world: w, args, out });
      return { world: w, command, stdout, stderr, exitCode, events };
    }

    const next = produce(world, (draft) => {
      const w = draft as World;
      // Keep the two repositories on one shared clock so commit times are
      // comparable across them, whichever side created them.
      if (w.origin) {
        const now = Math.max(w.local.clock, w.origin.clock);
        w.local.clock = now;
        w.origin.clock = now;
      }
      spec.handler({ world: w, args, out });
      if (w.origin) {
        const now = Math.max(w.local.clock, w.origin.clock);
        w.local.clock = now;
        w.origin.clock = now;
      }
      w.history.push(trimmed);
    });
    return { world: next, command, stdout, stderr, exitCode, events };
  } catch (err) {
    if (err instanceof GitError) {
      return {
        world,
        command,
        stdout,
        stderr: [...err.lines, ...err.hint],
        exitCode: err.exitCode,
        events: [],
      };
    }
    const friendly = friendlyError(err as Error);
    return { world, command, stdout, stderr: friendly.lines, exitCode: friendly.code, events: [] };
  }
}

/** Runs a script, throwing if any command fails. Used by scenarios and tests. */
export function runScript(world: World, commands: string[]): World {
  let w = world;
  for (const c of commands) {
    const r = execute(w, c);
    if (r.exitCode !== 0) {
      throw new Error(`script step failed: ${c}\n${r.stderr.join('\n')}`);
    }
    w = r.world;
  }
  return w;
}
