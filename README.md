<div align="center">

# AI Agent 3D

**A desktop companion that can see, listen, speak and take shape.**

A floating, customizable 3D AI assistant built with React, Three.js and Tauri.

![Version](https://img.shields.io/badge/version-0.1.0-F97316?style=flat-square)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![Tauri](https://img.shields.io/badge/Tauri-2-FFC131?style=flat-square&logo=tauri&logoColor=black)
![Rust](https://img.shields.io/badge/Rust-native-000000?style=flat-square&logo=rust)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-71717A?style=flat-square)

<img src="docs/screenshots/avatar.jpg" width="488" alt="AI Agent 3D floating interface with a demo robot avatar" />

<sub>Actual application UI in a browser preview with a temporary, original demo robot. The demo model itself is not distributed with this repository.</sub>

</div>

## Overview

AI Agent 3D explores a different way to interact with an AI assistant: an animated character that stays within reach while you work. The interface combines a compact overlay, configurable personality, model-provider settings and multimodal controls without requiring a full-screen chat window.

The project is an experimental v0.1.0 source snapshot. Native desktop and Android functionality is implemented in the source; individual runtime integrations and Android packaging still need device-level testing.

## Highlights

| Capability | Implementation |
| --- | --- |
| **Interactive 3D avatar** | VRM models, VRMA animation slots, idle motion, rotation and zoom via Three.js. |
| **Conversation** | Compact chat panel, a configurable system prompt and long-term memory controls. |
| **Model flexibility** | Ollama, local GGUF inference integration and an optional OpenAI-compatible cloud endpoint. |
| **Voice interaction** | Speech recognition, avatar speech, Piper and Edge TTS integration, plus browser speech support. |
| **Visual context** | Optional camera and screen-vision controls; actual access depends on platform permissions. |
| **Desktop presence** | Tauri overlay with a transparent, always-on-top Windows window and native commands. |
| **Mobile companion** | Custom Kotlin Android overlay service and mobile inference integration. |

## Interface gallery

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/chat.jpg" alt="Expanded conversation panel with the demo robot"><br><b>01 / Conversation</b><br><sub>Open the chat without losing the floating assistant.</sub></td>
    <td width="50%"><img src="docs/screenshots/settings.jpg" alt="Agent identity, personality and memory settings"><br><b>02 / Identity</b><br><sub>Customize the agent name, persona and memory.</sub></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="docs/screenshots/avatar-settings.jpg" width="620" alt="Avatar and motion configuration"><br><b>03 / Avatar studio</b><br><sub>Import a VRM model and manage custom VRMA animation slots.</sub></td>
  </tr>
</table>

Screenshots were captured from the running frontend with default settings and no private conversations, using an original temporary robot in place of the excluded avatar asset. They demonstrate the UI, not a live AI response or native Android execution.

## Architecture

```mermaid
flowchart LR
    UI["React overlay / settings"] --> AV["Three.js + VRM renderer"]
    UI --> S["Conversation, memory, voice and vision services"]
    S --> P["Ollama / compatible cloud API"]
    S --> B["Tauri bridge"]
    B --> R["Rust native commands and local LLM"]
    B --> A["Android Kotlin overlay service"]
```

| Layer | Stack |
| --- | --- |
| UI | React 19, TypeScript, Vite 6 |
| Rendering | Three.js, @pixiv/three-vrm, @pixiv/three-vrm-animation |
| Native runtime | Tauri 2, Rust |
| Mobile | Kotlin, Android Gradle |
| AI integrations | Ollama, GGUF runtime, compatible cloud API |

## Getting started

### Requirements

- Node.js and npm
- Rust stable toolchain and Tauri 2 prerequisites
- On Windows: MSVC C++ build tools and WebView2
- An AI provider configured separately; local models and voice engines are not bundled
- A VRM model you have permission to use

### Run on desktop

```bash
git clone https://github.com/kenzyel/ai-agent-3d.git
cd ai-agent-3d
npm ci
npm run tauri dev
```

For a browser-only UI preview:

```bash
npm run dev
```

Native features are unavailable in an ordinary browser preview. Open **Pengaturan → Avatar & Gerak → Impor .vrm** to select your own supported model. Since the original avatar and fallback pose images are not distributed, the character area may be empty until a valid model is imported. Add your own authorized VRMA animations if desired.

In **Otak & Suara**, configure the model provider and voice options. Ollama must be running separately for the Ollama integration; cloud API credentials should be entered locally, never committed. Optional native runtimes may need separate setup.

### Android

The custom Android project is under `src-tauri/gen/android/`. Set up a compatible Android SDK (the project specifies API 37), NDK, JDK, Rust Android target and Tauri mobile prerequisites.

```bash
npm ci
rustup target add aarch64-linux-android
npm run tauri android build
```

Tauri generates machine-specific build files. Preserve the existing custom Kotlin sources when configuring the mobile project. Local GGUF inference additionally requires a compatible llama-server runtime (including the appropriate native library) and a separately obtained model. Android packaging and on-device execution have not been verified for this snapshot.

## Source layout

```text
src/
  components/         Avatar renderer, chat and settings
  services/           AI, memory, speech, vision and bridge
  types/              Shared frontend types
src-tauri/
  src/                Native Rust commands and inference
  gen/android/        Android/Kotlin integration
  icons/              Application icons
scripts/              Build and test utilities
public/               Local avatar/animation asset directories
docs/screenshots/     Actual frontend preview captures
```

## Verification

| Check | Snapshot result |
| --- | --- |
| TypeScript and Vite production build | Passed |
| Windows Rust compilation check (`cargo check --locked --offline`) | Passed |
| Frontend preview | Four screenshots captured |
| Full Windows installer / Android APK / runtime integrations | Not verified |

```bash
npm run build
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

## Assets, privacy and distribution

This repository contains the latest source snapshot, not old app versions, build caches, installers, APKs, model weights, private configuration or signing materials. The original bundled VRM restricts redistribution and the external VRMA animation files do not have verified redistribution permission, so neither is included. Bring your own licensed assets; use only content you have appropriate rights to use.

Third-party dependencies remain under their respective licenses. No new project-wide open-source license is granted by this README. Native camera, microphone, screen and model-provider features should be used only with the appropriate permissions and awareness of where data is processed.

---

<div align="center"><sub>AI Agent 3D · Experimental portfolio project · v0.1.0</sub></div>
