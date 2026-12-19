# Guia de Compilação Desktop Nativo (Tauri) — macOS e Windows

Este documento explica como compilar o **Workestra Stage Pianos** usando **Tauri** (o motor principal desktop nativo) para rodar liso, com latência ultrabaixa e 100% offline no seu **Mac** e no **Windows**.

---

## 1. Por que Tauri é a melhor escolha para o ao vivo?

| Característica | Tauri (Oficial / Nativo) | Electron (Alternativa) |
|---|---|---|
| **Tamanho do instalador** | **~15 a 20 MB** (leve e rápido) | 120 a 200 MB |
| **Consumo de Memória RAM** | **~35 a 60 MB** | 250 a 450 MB |
| **Áudio no macOS** | **CoreAudio nativo (~2.7 ms)** via WKWebView | CoreAudio via Chromium |
| **Áudio no Windows** | **WASAPI nativo (~2.7 ms)** via WebView2 | WASAPI via Chromium |
| **Estabilidade no palco** | Sem engasgos de lixo de memória, início instantâneo | Mais pesado para inicializar |

> **O Tauri funciona no Mac e no Windows?**
> **SIM, 100%!** O Tauri compila para binários nativos de cada sistema:
> - No **macOS**: gera pacote `.app` e instalador `.dmg` (compatível com Mac Intel e Apple Silicon M1/M2/M3/M4).
> - No **Windows**: gera executável `.exe` e instalador `.msi` independente.

---

## 2. Como compilar no macOS (`.app` / `.dmg`)

No seu Mac, você só precisa ter o **Rust** instalado (caso ainda não tenha, instale em 1 minuto com `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`).

1. **Testar e rodar em desenvolvimento direto no Mac:**
   ```bash
   npm run tauri:dev
   ```
   *O aplicativo abre como uma janela nativa do macOS conectada diretamente ao CoreAudio.*

2. **Gerar o executável final de produção (`.dmg` e `.app`):**
   ```bash
   npm run tauri:build
   ```
   *Os arquivos prontos para show ficam em: `src-tauri/target/release/bundle/dmg/` e `bundle/macos/`.*

---

## 3. Como compilar no Windows (`.exe` / `.msi`)

No seu computador Windows:

1. **Testar e rodar em desenvolvimento:**
   ```bash
   npm run tauri:dev
   ```

2. **Gerar o executável e instalador final Windows:**
   ```bash
   npm run tauri:build
   ```
   *O instalador `.msi` e o executável `.exe` ficam em: `src-tauri/target/release/bundle/msi/`.*

---

## 4. O que o Tauri carrega offline?

O binário gerado pelo Tauri inclui **todos os motores de síntese e reprodução de timbres da Workestra**, rodando 100% offline:
- **Pianos Acústicos e EPs**: Amostras multizona sem latência, ressonância por simpatia, *Dyn Comp* e *Unison* estéreo.
- **Timbres Nord**: Decodificador nativo de arquivos `.npno`, `.nsmp`, `.nsmp3` e `.nsmp4`.
- **SoundFonts**: Motor `SpessaSynth` para `.sf2` e `.sf3` com troca de canais sem corte de notas (SST).
- **Órgão B3 / Farfisa / Vox**: Síntese aditiva pura com drawbars, Leslie rotativo e Overdrive valvulado.
- **Sintetizador Analógico**: 3 camadas independentes (A, B, C) com filtros cascateados (LP24, LP12, HP, BP) e Arpeggiador de alta precisão.
- **Pads e Bateria**: Pads contínuos com transição suave e pads de bateria com disparo instantâneo.
- **Processamento Master**: Reverb de estúdio com pre-delay, EQ de 8 bandas e Compressor/Limiter transparente.

---

## 5. Como conferir dentro do app

Ao abrir o app no Mac ou Windows, clique em **ÁUDIO / MIDI** no topo da tela:
- O estado exibirá o motor ativo com latência base de **~2 a 4 ms**.
- Em **Buffer / Latência**, selecione **Ultra (~2.7ms)** e **Sample Rate 48.0 kHz**.
- Conecte seu teclado ou controlador MIDI USB: ele é detectado automaticamente sem necessidade de drivers adicionais.
