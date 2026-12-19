#!/usr/bin/env node
/**
 * Script de Preparação, Diagnóstico e Empacotamento Desktop Offline (Windows & macOS)
 * Garante que você nunca esqueça qual motor de áudio (Offline Embutido vs FluidSynth Nativo)
 * será ativado ao gerar o instalador para Windows (.exe/.msi) ou macOS (.dmg/.app).
 *
 * Uso:
 *   npm run desktop:check
 *   npm run desktop:build
 *   node desktop-bridge/build-desktop.mjs --init-electron
 *   node desktop-bridge/build-desktop.mjs --target=win
 *   node desktop-bridge/build-desktop.mjs --target=mac
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const isCheckOnly = args.includes('--check');
const shouldInitElectron = args.includes('--init-electron');
const shouldForceOverwrite = args.includes('--force');
const skipViteBuild = args.includes('--skip-build');
const targetArg = args.find((a) => a.startsWith('--target='));
const targetPlatform = targetArg ? targetArg.split('=')[1] : process.platform === 'darwin' ? 'mac' : 'win';

function exists(relPath) {
  return fs.existsSync(path.join(ROOT_DIR, relPath));
}

function commandExists(cmd) {
  if (cmd === 'fluidsynth') {
    const commonPaths = [
      '/opt/homebrew/bin/fluidsynth',
      '/usr/local/bin/fluidsynth',
      '/usr/bin/fluidsynth',
      'C:\\ProgramData\\chocolatey\\bin\\fluidsynth.exe',
      'C:\\tools\\fluidsynth\\bin\\fluidsynth.exe',
    ];
    if (commonPaths.some((p) => fs.existsSync(p))) return true;
  }
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const res = spawnSync(probe, [cmd], { stdio: 'ignore' });
  return res.status === 0;
}

function printHeader(title) {
  console.log('\n====================================================================');
  console.log(` ${title}`);
  console.log('====================================================================');
}

function detectEnvironment() {
  const hasDist = exists('dist/index.html');
  const hasElectronFolder = exists('electron/main.cjs') || exists('electron/main.js');
  const hasTauriFolder = exists('src-tauri/Cargo.toml');
  const hasFluidSynthCli = commandExists('fluidsynth');
  const hasCargo = commandExists('cargo');

  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  } catch {
    pkg = {};
  }

  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const hasElectronDep = Boolean(allDeps.electron || allDeps['electron-builder']);
  const hasTauriDep = Boolean(allDeps['@tauri-apps/cli']);

  return {
    hasDist,
    hasElectronFolder,
    hasTauriFolder,
    hasFluidSynthCli,
    hasCargo,
    hasElectronDep,
    hasTauriDep,
    nativeEngineReady: (hasElectronFolder || hasTauriFolder) && hasFluidSynthCli,
  };
}

function initElectronScaffold() {
  const electronDir = path.join(ROOT_DIR, 'electron');
  const tplDir = path.join(__dirname, 'templates');

  if (!fs.existsSync(electronDir)) {
    fs.mkdirSync(electronDir, { recursive: true });
  }

  const filesToCopy = [
    ['electron-main.cjs', 'main.cjs'],
    ['electron-preload.cjs', 'preload.cjs'],
  ];

  for (const [srcName, dstName] of filesToCopy) {
    const src = path.join(tplDir, srcName);
    const dst = path.join(electronDir, dstName);
    if (!fs.existsSync(src)) {
      console.error(`[ERRO] Template ausente: ${src}`);
      process.exitCode = 1;
      return;
    }
    if (shouldForceOverwrite || !fs.existsSync(dst)) {
      const existedBefore = fs.existsSync(dst);
      fs.copyFileSync(src, dst);
      console.log(`[OK] ${existedBefore ? 'Atualizado' : 'Criado'}: electron/${dstName}`);
    } else {
      console.log(`[SKIP] Já existe: electron/${dstName} (use --force para atualizar)`);
    }
  }

  console.log('\nPróximos passos para empacotar via Electron (Win/Mac):');
  console.log('  1. Instale Electron localmente (no PC/Mac de build):');
  console.log('     npm install -D electron electron-builder');
  console.log('  2. [Opcional] Instale FluidSynth se desejar acelerar SoundFonts .sf2/.sf3 via CLI nativo:');
  console.log('     - Windows: choco install fluidsynth  (ou baixe o ZIP oficial e adicione ao PATH)');
  console.log('     - macOS:   brew install fluid-synth');
  console.log('     (Sem FluidSynth, o Electron roda direto em CoreAudio/WASAPI ~2.7ms com todos os timbres)');
  console.log('  3. Rode: npm run build && npx electron electron/main.cjs');
}

function printAudioEngineSummary(env) {
  printHeader('WORKESTRA STAGE PIANOS — CHECKLIST DE ÁUDIO OFFLINE (WIN / MAC)');

  console.log(`Plataforma alvo selecionada : ${targetPlatform === 'mac' ? 'macOS (.dmg / .app)' : 'Windows (.exe / .msi)'}`);
  console.log(`Bundle Web (dist/index.html): ${env.hasDist ? 'PRONTO' : 'AINDA NÃO COMPILADO'}`);
  console.log(`Wrapper Electron (electron/): ${env.hasElectronFolder ? 'PRESENTE' : 'AUSENTE'}`);
  console.log(`Wrapper Tauri (src-tauri/)  : ${env.hasTauriFolder ? 'PRESENTE' : 'AUSENTE'}`);
  console.log(`FluidSynth no PATH          : ${env.hasFluidSynthCli ? 'DETECTADO' : 'NÃO DETECTADO (Opcional)'}`);
  console.log(`Rust / Cargo (para Tauri)   : ${env.hasCargo ? 'DETECTADO' : 'NÃO DETECTADO'}`);

  console.log('\n--- QUAL MOTOR SERÁ USADO AO RODAR OFFLINE? ---');
  if (env.nativeEngineReady) {
    console.log('[MODO FLUIDSYNTH + COREAUDIO/WASAPI] FluidSynth Nativo detectado + drivers de baixa latência.');
    console.log('A ponte NativeAudioBridge conectará automaticamente ao abrir o app.');
  } else if (env.hasElectronFolder || env.hasTauriFolder) {
    console.log('[MODO DESKTOP DIRETO (COREAUDIO / WASAPI)] Latência ultra-baixa (~2.7ms) ativa no wrapper.');
    console.log('Todos os timbres (.npno, .nsmp3, .nsmp4, .sf2, .sf3, .sfz, .wav, Organ Aditivo, Synth Analog)');
    console.log('rodam nativamente em tempo real sem necessidade de instalar binários extras.');
  } else {
    console.log('\n[MODO EMBUTIDO OFFLINE] Motores internos prontos (100% offline):');
    console.log('  • .sf2 / .sf3            -> SpessaSynth (AudioWorklet offline)');
    console.log('  • .npno / .nsmp3 / .nsmp4-> Decodificador Nord Nativo (offline)');
    console.log('  • .wav / .flac / .sfz    -> WebAudio PCM & Multi-Zonas (offline)');
    console.log('  • Organ                  -> Motor Aditivo Nativo B3/Farf/Vox/Pipe');
    console.log('\nPara gerar executáveis Windows/macOS com CoreAudio/WASAPI direto (~2.7ms):');
    console.log('  • Electron: node desktop-bridge/build-desktop.mjs --init-electron');
    console.log('  • Tauri:    npm run tauri:build  (requer Rust/Cargo)');
    console.log('  • Leia:     desktop-bridge/GUIA_COMPILACAO_WIN_MAC.md');
  }
  console.log('====================================================================\n');
}

function main() {
  if (shouldInitElectron) {
    initElectronScaffold();
  }

  if (!isCheckOnly && !skipViteBuild) {
    console.log('[1/2] Compilando aplicação web offline (vite build)...');
    execSync('npm run build', { cwd: ROOT_DIR, stdio: 'inherit' });
  }

  const env = detectEnvironment();
  printAudioEngineSummary(env);

  if (!isCheckOnly && env.hasTauriFolder && env.hasCargo) {
    console.log(`[2/2] Gerando pacote Tauri para ${targetPlatform}...`);
    execSync('npx @tauri-apps/cli@^1 build', { cwd: ROOT_DIR, stdio: 'inherit' });
  } else if (!isCheckOnly && env.hasElectronFolder && env.hasElectronDep) {
    console.log(`[2/2] Gerando pacote Electron para ${targetPlatform}...`);
    const flag = targetPlatform === 'mac' ? '--mac' : '--win';
    execSync(`npx electron-builder ${flag}`, { cwd: ROOT_DIR, stdio: 'inherit' });
  } else if (!isCheckOnly) {
    console.log('[INFO] Build web offline concluído em dist/. Rust/Cargo ou Electron não');
    console.log('       instalados neste ambiente para empacotar o executável final.');
  }
}

main();
