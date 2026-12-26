import type { ActiveWindowInfo, AgentConfig, OllamaModelInfo } from '../types/overlay';
import {
  controlMedia,
  exitOverlayApp,
  getSystemStatus,
  isTauriRuntime,
  lockOsScreen,
  ollamaProxyChatStream,
  ollamaProxyJson,
  openOsApp,
  openOsPath,
  openOsUrl,
  startLocalLlamaServer,
} from './tauriBridge';

export interface AgentToolHooks {
  onSaveMemory?: (fact: string) => void;
  onDeleteMemory?: (keyword: string) => number;
  onSetTimer?: (seconds: number, label: string) => void;
}

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: OllamaToolCall[];
}

export interface OllamaToolCall {
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
}

interface OllamaStreamChunk {
  message?: {
    role?: string;
    content?: string;
    tool_calls?: OllamaToolCall[];
  };
  done?: boolean;
  error?: string;
}

const OS_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'open_app',
      description:
        'Membuka aplikasi lokal di Windows (contoh: notepad, calc, code, chrome, explorer, spotify).',
      parameters: {
        type: 'object',
        properties: {
          app_name: {
            type: 'string',
            description: 'Nama executable atau nama aplikasi Windows yang akan dibuka.',
          },
        },
        required: ['app_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_url',
      description: 'Membuka tautan web (http:// atau https://) di browser default pengguna.',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'URL lengkap yang diawali http:// atau https://.',
          },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_path',
      description:
        'Membuka folder atau file lokal di Windows Explorer (bisa pakai nama singkat: desktop, downloads, documents, pictures, videos, music, atau path lengkap seperti C:\\Users\\...).',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'Nama folder umum (downloads/desktop/documents/pictures/videos/music) atau path file/folder lengkap.',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'media_control',
      description:
        'Mengontrol volume Windows atau pemutar media/musik (play, pause, lagu berikutnya, lagu sebelumnya, mute, naik/turunkan volume).',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['volume_up', 'volume_down', 'mute', 'play_pause', 'next', 'prev'],
            description: 'Aksi kontrol audio/media yang diinginkan.',
          },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_timer',
      description:
        'Memasang timer / pengingat mundur yang akan berbunyi dan berbicara saat waktu habis.',
      parameters: {
        type: 'object',
        properties: {
          seconds: {
            type: 'number',
            description: 'Durasi timer dalam detik (contoh: 60 untuk 1 menit, 300 untuk 5 menit).',
          },
          label: {
            type: 'string',
            description: 'Pesan atau label pengingat singkat (contoh: Istirahat, Angkat jemuran, Meeting).',
          },
        },
        required: ['seconds', 'label'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_memory',
      description:
        'Menyimpan fakta penting tentang pengguna ke memori jangka panjang (nama pengguna, hobi, preferensi, catatan penting) agar diingat di sesi berikutnya.',
      parameters: {
        type: 'object',
        properties: {
          fact: {
            type: 'string',
            description: 'Ringkasan singkat fakta yang perlu diingat.',
          },
        },
        required: ['fact'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_memory',
      description: 'Menghapus catatan memori jangka panjang yang cocok dengan kata kunci tertentu.',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description: 'Kata kunci dari memori yang ingin dilupakan/dihapus.',
          },
        },
        required: ['keyword'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_system_status',
      description:
        'Membaca status kesehatan laptop Windows saat ini: persentase baterai, status cas, penggunaan RAM, dan beban CPU. Gunakan saat pengguna menanyakan baterai, RAM, CPU, atau kenapa laptop lemot.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'lock_screen',
      description:
        'Mengunci layar Windows (Lock Workstation / Win+L). Hanya panggil jika pengguna meminta mengunci layar atau lock PC.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'exit_app',
      description:
        'Menutup dan menghentikan aplikasi AI Agent 3D sepenuhnya. Hanya panggil jika pengguna secara eksplisit meminta keluar atau mematikan agen.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];

export async function fetchOllamaModels(baseUrl: string): Promise<OllamaModelInfo[]> {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  let data: { models?: Array<{ name: string; size?: number }> };

  if (isTauriRuntime()) {
    const raw = await ollamaProxyJson(`${normalized}/api/tags`, 'GET');
    data = JSON.parse(raw) as { models?: Array<{ name: string; size?: number }> };
  } else {
    const res = await fetch(`${normalized}/api/tags`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`Ollama merespons HTTP ${res.status}. Pastikan Ollama sedang berjalan.`);
    }
    data = (await res.json()) as {
      models?: Array<{ name: string; size?: number }>;
    };
  }

  return (data.models ?? []).map((m) => ({
    name: m.name,
    sizeBytes: m.size,
  }));
}

/**
 * Transcribes 16 kHz mono WAV base64 audio locally using an audio-capable Ollama model (e.g. gemma4:e4b).
 */
export async function transcribeAudioWithOllama(params: {
  config: AgentConfig;
  wavBase64: string;
  signal?: AbortSignal;
}): Promise<string> {
  const { config, wavBase64, signal } = params;
  const normalized = config.ollamaBaseUrl.trim().replace(/\/+$/, '');
  const langLabel =
    config.sttLang === 'en-US'
      ? 'English'
      : config.sttLang === 'ja-JP'
        ? 'Japanese'
        : 'Bahasa Indonesia';

  const requestBody = JSON.stringify({
    model: config.ollamaModel,
    think: false,
    temperature: 0,
    max_tokens: 180,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Transkripsikan ucapan dalam audio ini secara akurat (bahasa utama: ${langLabel}). Kembalikan HANYA teks transkripsinya tanpa tanda kutip atau penjelasan. Jika audio hanya hening/noise tanpa kata yang jelas, balas tepat: [KOSONG]`,
          },
          {
            type: 'input_audio',
            input_audio: {
              data: wavBase64,
              format: 'wav',
            },
          },
        ],
      },
    ],
  });

  let data: { choices?: Array<{ message?: { content?: string } }> };

  if (isTauriRuntime()) {
    const raw = await ollamaProxyJson(`${normalized}/v1/chat/completions`, 'POST', requestBody);
    data = JSON.parse(raw) as { choices?: Array<{ message?: { content?: string } }> };
  } else {
    const response = await fetch(`${normalized}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: requestBody,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      if (errText.toLowerCase().includes('audio') || response.status === 400) {
        throw new Error(
          `Model '${config.ollamaModel}' belum mendukung input audio. Pilih model audio seperti gemma4:e4b di Pengaturan.`,
        );
      }
      throw new Error(errText || `Gagal transkripsi audio (HTTP ${response.status}).`);
    }

    data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
  }
  const raw = (data.choices?.[0]?.message?.content ?? '').trim();
  if (!raw || raw.toUpperCase().includes('[KOSONG]')) {
    return '';
  }
  return raw.replace(/^["']|["']$/g, '').trim();
}

async function executeOsTool(
  call: OllamaToolCall,
  hooks?: AgentToolHooks,
): Promise<{
  summary: string;
  shouldExit?: boolean;
}> {
  const name = call.function.name;
  const args = call.function.arguments ?? {};

  if (name === 'open_app') {
    const appName = String(args.app_name ?? '').trim();
    const result = await openOsApp(appName);
    return { summary: result };
  }

  if (name === 'open_url') {
    const url = String(args.url ?? '').trim();
    const result = await openOsUrl(url);
    return { summary: result };
  }

  if (name === 'open_path') {
    const target = String(args.target ?? '').trim();
    const result = await openOsPath(target);
    return { summary: result };
  }

  if (name === 'media_control') {
    const action = String(args.action ?? '').trim();
    const result = await controlMedia(action);
    return { summary: result };
  }

  if (name === 'set_timer') {
    const rawSecs = Number(args.seconds);
    const secs = Number.isFinite(rawSecs) ? Math.max(5, Math.min(86400, Math.round(rawSecs))) : 60;
    const label = String(args.label ?? 'Pengingat').trim() || 'Pengingat';
    hooks?.onSetTimer?.(secs, label);
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    const durText = mins > 0 ? (rem > 0 ? `${mins} menit ${rem} detik` : `${mins} menit`) : `${secs} detik`;
    return { summary: `Timer '${label}' dipasang selama ${durText}.` };
  }

  if (name === 'save_memory') {
    const fact = String(args.fact ?? '').trim();
    if (!fact) return { summary: 'Fakta memori kosong.' };
    hooks?.onSaveMemory?.(fact);
    return { summary: `Tersimpan di memori: "${fact}".` };
  }

  if (name === 'delete_memory') {
    const keyword = String(args.keyword ?? '').trim();
    const removed = hooks?.onDeleteMemory?.(keyword) ?? 0;
    return {
      summary:
        removed > 0
          ? `Berhasil melupakan ${removed} catatan memori terkait '${keyword}'.`
          : `Tidak ada catatan memori yang cocok dengan '${keyword}'.`,
    };
  }

  if (name === 'get_system_status') {
    const status = await getSystemStatus();
    return { summary: status };
  }

  if (name === 'lock_screen') {
    const res = await lockOsScreen();
    return { summary: res };
  }

  if (name === 'exit_app') {
    return {
      summary: 'Menutup aplikasi AI Agent 3D sesuai permintaan pengguna.',
      shouldExit: true,
    };
  }

  return { summary: `Tool '${name}' tidak dikenal.` };
}

function buildSystemMessage(
  config: AgentConfig,
  activeWindow?: ActiveWindowInfo | null,
  imageSource?: 'webcam' | 'screen' | null,
  memoryFacts?: string[],
): OllamaMessage {
  const screenNote = activeWindow?.title
    ? ` Konteks layar saat ini: pengguna sedang membuka jendela "${activeWindow.title}" (kategori: ${activeWindow.category}). Gunakan konteks ini hanya jika relevan dengan pertanyaan pengguna.`
    : '';
  const visionNote =
    imageSource === 'screen'
      ? ' Mode Screen Vision aktif: pengguna melampirkan tangkapan layar laptop mereka saat ini pada pesan terakhir. Baca teks/error/tampilan di layar tersebut dan jawab dengan spesifik dan ringkas.'
      : imageSource === 'webcam'
        ? ' Mode Kamera aktif: pengguna melampirkan snapshot kamera real-time pada pesan terakhirnya. Amati gambar tersebut bila relevan dengan pertanyaan pengguna.'
        : '';
  const memoryNote =
    memoryFacts && memoryFacts.length > 0
      ? ` Memori jangka panjang tentang pengguna (ingat selalu): ${memoryFacts.map((f) => `- ${f}`).join(' ')}`
      : '';
  return {
    role: 'system',
    content: `Nama kamu adalah ${config.agentName}. ${config.systemPrompt}${memoryNote}${screenNote}${visionNote}`,
  };
}

async function runSingleStreamTurn(params: {
  baseUrl: string;
  model: string;
  messages: OllamaMessage[];
  enableTools: boolean;
  signal?: AbortSignal;
  onToken: (token: string) => void;
}): Promise<{ content: string; toolCalls: OllamaToolCall[] }> {
  const { baseUrl, model, messages, enableTools, signal, onToken } = params;
  const normalized = baseUrl.trim().replace(/\/+$/, '');

  const payload: Record<string, unknown> = {
    model,
    messages,
    stream: true,
    keep_alive: '2m',
  };
  if (enableTools) {
    payload.tools = OS_TOOLS;
  }

  if (isTauriRuntime()) {
    let content = '';
    const toolCalls: OllamaToolCall[] = [];
    let streamError: string | null = null;

    await ollamaProxyChatStream(
      `${normalized}/api/chat`,
      JSON.stringify(payload),
      (line) => {
        try {
          const chunk = JSON.parse(line) as OllamaStreamChunk;
          if (chunk.error) {
            streamError = chunk.error;
            return;
          }
          if (chunk.message?.content) {
            content += chunk.message.content;
            onToken(chunk.message.content);
          }
          if (chunk.message?.tool_calls?.length) {
            toolCalls.push(...chunk.message.tool_calls);
          }
        } catch {
          // Ignore non-JSON partial lines
        }
      },
      signal,
    );

    if (streamError) {
      throw new Error(streamError);
    }
    return { content, toolCalls };
  }

  const response = await fetch(`${normalized}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(text || `Ollama HTTP ${response.status}`);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Browser/WebView tidak mendukung streaming body.');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  const toolCalls: OllamaToolCall[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const chunk = JSON.parse(trimmed) as OllamaStreamChunk;
      if (chunk.error) {
        throw new Error(chunk.error);
      }
      if (chunk.message?.content) {
        content += chunk.message.content;
        onToken(chunk.message.content);
      }
      if (chunk.message?.tool_calls?.length) {
        toolCalls.push(...chunk.message.tool_calls);
      }
    }
  }

  if (buffer.trim()) {
    const chunk = JSON.parse(buffer.trim()) as OllamaStreamChunk;
    if (chunk.message?.content) {
      content += chunk.message.content;
      onToken(chunk.message.content);
    }
    if (chunk.message?.tool_calls?.length) {
      toolCalls.push(...chunk.message.tool_calls);
    }
  }

  return { content, toolCalls };
}

export async function streamOllamaChat(params: {
  config: AgentConfig;
  history: OllamaMessage[];
  activeWindow?: ActiveWindowInfo | null;
  visionImageBase64?: string | null;
  screenImageBase64?: string | null;
  memoryFacts?: string[];
  toolHooks?: AgentToolHooks;
  signal?: AbortSignal;
  onToken: (token: string) => void;
  onToolEvent?: (note: string) => void;
}): Promise<{ finalContent: string; toolNotes: string[] }> {
  const {
    config,
    history,
    activeWindow,
    visionImageBase64,
    screenImageBase64,
    memoryFacts,
    toolHooks,
    signal,
    onToken,
    onToolEvent,
  } = params;

  const attachedImage = screenImageBase64 || visionImageBase64 || null;
  const imageSource: 'webcam' | 'screen' | null = screenImageBase64
    ? 'screen'
    : visionImageBase64
      ? 'webcam'
      : null;

  // Attach compressed JPEG base64 snapshot (Screen Vision or Webcam) to the latest user message
  const preparedHistory: OllamaMessage[] = history.map((msg, idx) => {
    if (attachedImage && idx === history.length - 1 && msg.role === 'user') {
      return {
        ...msg,
        images: [attachedImage],
      };
    }
    return msg;
  });

  const messages: OllamaMessage[] = [
    buildSystemMessage(config, activeWindow, imageSource, memoryFacts),
    ...preparedHistory,
  ];

  // OpenAI-compatible SSE streaming path for On-Device Local .gguf (llama-server) OR Cloud API (Gemini / Groq / OpenAI)
  if (config.aiProvider === 'local-gguf' || config.aiProvider === 'cloud-api') {
    let endpointUrl = config.cloudApiUrl.trim();
    let modelName = config.cloudModel.trim() || 'gemini-2.5-flash';
    const headers: Record<string, string> = {};

    if (config.aiProvider === 'local-gguf') {
      if (!config.localGgufModel) {
        throw new Error(
          'Belum ada model lokal (.gguf) yang dipilih. Buka Pengaturan -> 04 Otak & Suara untuk mengunduh model lokal.',
        );
      }
      const localBase = await startLocalLlamaServer(config.localGgufModel);
      endpointUrl = `${localBase}/v1/chat/completions`;
      modelName = config.localGgufModel;
    } else {
      if (!endpointUrl) {
        throw new Error('Endpoint URL Cloud API belum diisi di Pengaturan.');
      }
      if (config.cloudApiKey.trim()) {
        headers.Authorization = `Bearer ${config.cloudApiKey.trim()}`;
      }
    }

    const openAiMessages = messages.map((m) => {
      if (m.images && m.images.length > 0) {
        return {
          role: m.role,
          content: [
            { type: 'text', text: m.content },
            ...m.images.map((b64) => ({
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${b64}` },
            })),
          ],
        };
      }
      return { role: m.role, content: m.content };
    });

    const bodyStr = JSON.stringify({
      model: modelName,
      messages: openAiMessages,
      stream: true,
    });

    let finalContent = '';
    const parseSseLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed === 'data: [DONE]' || trimmed === '[DONE]') return;
      const jsonStr = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
      try {
        const parsed = JSON.parse(jsonStr) as {
          choices?: Array<{ delta?: { content?: string }; message?: { content?: string } }>;
        };
        const delta =
          parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? '';
        if (delta) {
          finalContent += delta;
          onToken(delta);
        }
      } catch {
        // Ignore SSE comments / keep-alive lines
      }
    };

    if (isTauriRuntime()) {
      await ollamaProxyChatStream(endpointUrl, bodyStr, parseSseLine, signal, headers);
    } else {
      const res = await fetch(endpointUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: bodyStr,
        signal,
      });
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        throw new Error(errTxt || `AI API HTTP ${res.status}`);
      }
      const reader = res.body?.getReader();
      if (reader) {
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const l of lines) parseSseLine(l);
        }
        if (buf.trim()) parseSseLine(buf);
      }
    }

    return { finalContent, toolNotes: [] };
  }

  let turnResult: { content: string; toolCalls: OllamaToolCall[] };

  try {
    turnResult = await runSingleStreamTurn({
      baseUrl: config.ollamaBaseUrl,
      model: config.ollamaModel,
      messages,
      enableTools: true,
      signal,
      onToken,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Graceful fallback if the user's chosen model does not support Ollama native tool calling
    if (message.toLowerCase().includes('does not support tools')) {
      turnResult = await runSingleStreamTurn({
        baseUrl: config.ollamaBaseUrl,
        model: config.ollamaModel,
        messages,
        enableTools: false,
        signal,
        onToken,
      });
    } else {
      throw err;
    }
  }

  const toolNotes: string[] = [];
  if (turnResult.toolCalls.length === 0) {
    return { finalContent: turnResult.content, toolNotes };
  }

  // Execute requested OS tools
  let exitRequested = false;
  const toolResultMessages: OllamaMessage[] = [];

  for (const call of turnResult.toolCalls) {
    try {
      const outcome = await executeOsTool(call, toolHooks);
      toolNotes.push(outcome.summary);
      onToolEvent?.(outcome.summary);
      if (outcome.shouldExit) {
        exitRequested = true;
      }
      toolResultMessages.push({
        role: 'tool',
        content: outcome.summary,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const failure = `Gagal menjalankan ${call.function.name}: ${errMsg}`;
      toolNotes.push(failure);
      onToolEvent?.(failure);
      toolResultMessages.push({
        role: 'tool',
        content: failure,
      });
    }
  }

  if (exitRequested) {
    const farewell = turnResult.content || 'Sampai jumpa! Menutup aplikasi sekarang...';
    if (!turnResult.content) {
      onToken(farewell);
    }
    window.setTimeout(() => {
      void exitOverlayApp();
    }, 650);
    return { finalContent: farewell, toolNotes };
  }

  // Follow-up turn so the agent confirms the OS action naturally
  const followUpMessages: OllamaMessage[] = [
    ...messages,
    {
      role: 'assistant',
      content: turnResult.content,
      tool_calls: turnResult.toolCalls,
    },
    ...toolResultMessages,
  ];

  const followUp = await runSingleStreamTurn({
    baseUrl: config.ollamaBaseUrl,
    model: config.ollamaModel,
    messages: followUpMessages,
    enableTools: false,
    signal,
    onToken,
  });

  const combined = [turnResult.content, followUp.content].filter(Boolean).join('\n').trim();
  return { finalContent: combined || toolNotes.join(' '), toolNotes };
}
