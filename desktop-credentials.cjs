const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');

function protectWindowsData(value, decrypt) {
  const operation = decrypt ? 'Unprotect' : 'Protect';
  const program = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    $output = [Security.Cryptography.ProtectedData]::${operation}($bytes, $null, $scope)
    [Console]::Out.Write([Convert]::ToBase64String($output))
  `;
  const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(program, 'utf16le').toString('base64')], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal: AbortSignal.timeout(7000)
    });
    let output = '';
    child.stdout.setEncoding('ascii');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.length > 8192) child.kill();
    });
    child.on('error', () => reject(new Error('credential-protection')));
    child.stdin.on('error', () => reject(new Error('credential-protection')));
    child.on('close', code => {
      if (code === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(output)) resolve(Buffer.from(output, 'base64'));
      else reject(new Error('credential-protection'));
    });
    child.stdin.end(value.toString('base64'));
  });
}

function createDesktopCredentialStore() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return;
  const directory = path.join(process.env.LOCALAPPDATA, 'Melvor Idle 2 Calculator');
  const file = path.join(directory, 'account.dat');
  return {
    async read() {
      let info;
      try { info = await fs.stat(file); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      if (!info.isFile() || info.size > 8192) throw new Error('credential-protection');
      return JSON.parse((await protectWindowsData(await fs.readFile(file), true)).toString('utf8'));
    },
    async save(credentials) {
      const protectedData = await protectWindowsData(Buffer.from(JSON.stringify(credentials)), false);
      await fs.mkdir(directory, { recursive: true });
      const staged = path.join(directory, randomUUID() + '.tmp');
      try {
        await fs.writeFile(staged, protectedData, { flag: 'wx' });
        await fs.rename(staged, file);
      } finally { await fs.rm(staged, { force: true }); }
    },
    clear: () => fs.rm(file, { force: true })
  };
}

module.exports = { createDesktopCredentialStore };
