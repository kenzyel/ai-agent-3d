import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const cargoBin = path.join(os.homedir(), '.cargo', 'bin');
const env = { ...process.env };
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH';
const currentPath = env[pathKey] || '';

if (fs.existsSync(cargoBin) && !currentPath.toLowerCase().includes(cargoBin.toLowerCase())) {
  env[pathKey] = `${cargoBin}${path.delimiter}${currentPath}`;
}

const tauriEntry = path.join(process.cwd(), 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const args = [tauriEntry, ...process.argv.slice(2)];

const child = spawn(process.execPath, args, {
  stdio: 'inherit',
  env,
  shell: false,
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
