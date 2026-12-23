// Jailed workspace: file, search, git and terminal tools confined to one folder.
// Every path is resolved inside the workspace root; traversal outside is blocked.
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

const MAX_READ_BYTES = 200 * 1024;
const BLOCKED_COMMAND = /\b(rm\s+-rf\s+\/|mkfs|shutdown|reboot|format\s+[a-z]:|del\s+\/[sq]\s+[a-z]:\\)/i;

class Workspace {
  constructor(root) {
    this.root = path.resolve(root);
    fs.mkdirSync(this.root, { recursive: true });
  }

  resolveSafe(relPath) {
    const target = path.resolve(this.root, String(relPath || '.'));
    if (target !== this.root && !target.startsWith(this.root + path.sep)) {
      throw new Error(`Path escapes workspace: ${relPath}`);
    }
    return target;
  }

  list(relPath = '.') {
    const dir = this.resolveSafe(relPath);
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(e => e.name !== 'node_modules' && e.name !== '.git')
      .slice(0, 200)
      .map(e => ({ name: e.name, type: e.isDirectory() ? 'dir' : 'file' }));
  }

  read(relPath) {
    const file = this.resolveSafe(relPath);
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error(`Not a file: ${relPath}`);
    if (stat.size > MAX_READ_BYTES) throw new Error(`File too large (${stat.size} bytes, max ${MAX_READ_BYTES})`);
    return { path: relPath, content: fs.readFileSync(file, 'utf8') };
  }

  write(relPath, content) {
    const file = this.resolveSafe(relPath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const existed = fs.existsSync(file);
    fs.writeFileSync(file, String(content ?? ''), 'utf8');
    return { path: relPath, bytes: Buffer.byteLength(String(content ?? '')), created: !existed };
  }

  search(query, relPath = '.') {
    const root = this.resolveSafe(relPath);
    const needle = String(query || '').toLowerCase();
    if (!needle) throw new Error('Missing search query');
    const hits = [];
    const walk = (dir, depth) => {
      if (depth > 6 || hits.length >= 50) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, depth + 1);
        else if (e.isFile()) {
          try {
            if (fs.statSync(full).size > MAX_READ_BYTES) continue;
            const lines = fs.readFileSync(full, 'utf8').split('\n');
            lines.forEach((line, i) => {
              if (hits.length < 50 && line.toLowerCase().includes(needle)) {
                hits.push({ path: path.relative(this.root, full), line: i + 1, text: line.trim().slice(0, 200) });
              }
            });
          } catch { /* binary/unreadable: skip */ }
        }
      }
    };
    walk(root, 0);
    return { query, hits };
  }

  git(args) {
    return new Promise((resolve) => {
      execFile('git', args, { cwd: this.root, timeout: 30000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          output: String(stdout || '').slice(0, 6000),
          error: err ? String(stderr || err.message).slice(0, 1000) : undefined,
        });
      });
    });
  }

  // Terminal: runs inside the workspace only. Caller must gate this behind
  // user approval; obviously destructive commands are blocked outright.
  runCommand(command, timeoutMs = 60000) {
    const cmd = String(command || '').trim();
    if (!cmd) return Promise.resolve({ ok: false, error: 'Empty command' });
    if (BLOCKED_COMMAND.test(cmd)) return Promise.resolve({ ok: false, error: 'Blocked destructive command' });
    return new Promise((resolve) => {
      const child = spawn(cmd, { cwd: this.root, shell: true, timeout: timeoutMs });
      let out = '';
      let errOut = '';
      child.stdout.on('data', d => { out = (out + d).slice(-8000); });
      child.stderr.on('data', d => { errOut = (errOut + d).slice(-4000); });
      child.on('error', e => resolve({ ok: false, error: e.message }));
      child.on('close', code => resolve({ ok: code === 0, exitCode: code, output: out, error: errOut || undefined }));
    });
  }
}

module.exports = { Workspace };
