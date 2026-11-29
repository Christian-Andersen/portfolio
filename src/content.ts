export interface PanelLink {
  readonly label: string;
  readonly href: string;
  readonly external: boolean;
}

export type PanelBlock =
  | { readonly type: "paragraph"; readonly text: string }
  | { readonly type: "list"; readonly items: readonly string[] }
  | { readonly type: "links"; readonly links: readonly PanelLink[] };

export interface Panel {
  readonly id: string;
  readonly kicker: string;
  readonly title: string;
  readonly blocks: readonly PanelBlock[];
}

export type ColumnAction =
  | { readonly type: "link"; readonly href: string }
  | { readonly type: "panel"; readonly panelId: string };

export interface Column {
  readonly id: string;
  readonly index: string;
  readonly label: string;
  readonly meta: string;
  readonly action: ColumnAction;
}

const voiceAiOverride = import.meta.env.VITE_VOICE_AI_URL?.trim();

export const site = {
  name: "CHRISTIAN ANDERSEN",
  subtitle: "AI Engineering / Systems / Applied ML",
  githubUrl: "https://github.com/Christian-Andersen",
  // Placeholder: replace with the address you want to publish.
  email: "cdandersen98@gmail.com",
  voiceAiHref:
    voiceAiOverride && voiceAiOverride.length > 0
      ? voiceAiOverride
      : `${import.meta.env.BASE_URL}voice-ai/`,
  footerHint:
    "Look at a column for ~1.1s when Gaze Nav is on to activate, or click / use keyboard normally.",
} as const;

export const panels: readonly Panel[] = [
  {
    id: "systems",
    kicker: "02 / SYSTEMS",
    title: "Systems that stay small.",
    blocks: [
      {
        type: "paragraph",
        text: "Performance-sensitive infrastructure, inference runtimes, and tooling. I like the layer where correctness, latency, and memory layout are all visible at once.",
      },
      {
        type: "list",
        items: [
          "Zig and Rust services",
          "WebGPU and WebAssembly experiments",
          "ML inference pipelines",
          "Developer tooling and build systems",
        ],
      },
    ],
  },
  {
    id: "about",
    kicker: "03 / ABOUT",
    title: "Applied ML, close to the metal.",
    blocks: [
      {
        type: "paragraph",
        text: "I work across AI engineering and systems: prototyping models, turning them into products, and removing the layers that make them slow or opaque.",
      },
      {
        type: "paragraph",
        text: "This index is a static, client-side site. The gaze layer is an experiment in low-friction, hands-free navigation. Camera frames are processed locally and are never uploaded.",
      },
    ],
  },
  {
    id: "contact",
    kicker: "04 / CONTACT",
    title: "Open to good problems.",
    blocks: [
      {
        type: "paragraph",
        text: "Email or GitHub is best.",
      },
      {
        type: "links",
        links: [
          { label: "GITHUB ↗", href: site.githubUrl, external: true },
          { label: "EMAIL ↗", href: `mailto:${site.email}`, external: false },
        ],
      },
    ],
  },
];

export const columns: readonly Column[] = [
  {
    id: "voice-ai",
    index: "01",
    label: "voice-ai",
    meta: "webgpu debate",
    action: { type: "link", href: site.voiceAiHref },
  },
  {
    id: "systems",
    index: "02",
    label: "systems",
    meta: "zig / rust / ml",
    action: { type: "panel", panelId: "systems" },
  },
  {
    id: "about",
    index: "03",
    label: "about",
    meta: "background",
    action: { type: "panel", panelId: "about" },
  },
  {
    id: "contact",
    index: "04",
    label: "contact",
    meta: "email / links",
    action: { type: "panel", panelId: "contact" },
  },
];
