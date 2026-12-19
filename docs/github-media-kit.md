# GitHub Presentation & Media Kit

Reference guide for CosmoCode's public GitHub repository metadata, brand assets, and release media checklist.

## 1. Repository Metadata (GitHub About)

- **Short Description (EN):**
  > Personal AI workspace for Windows: local llama.cpp models & cloud APIs, hardware-aware model discovery, Obsidian vault, documents & tools.
- **Website:** Link to the latest GitHub Release or project landing page once published.
- **GitHub Topics:**
  `ai-workspace`, `local-llm`, `llama-cpp`, `tauri`, `windows`, `obsidian`, `mcp`, `huggingface`, `gguf`, `desktop-app`, `open-source`, `rust`

## 2. Social Preview

- Source graphic: [`assets/social-preview.svg`](../assets/social-preview.svg) (`1280×640`, dark charcoal `#141413` with subtle orbital lines and CosmoCode's star emblem).
- GitHub requires a PNG or JPG for **Settings → General → Social preview**. Export `assets/social-preview.svg` to `1280×640` PNG (e.g., via browser screenshot or Inkscape/Figma) and upload it in repository settings.

## 3. Public Assets Layout

```text
CosmoCode.mp4                   # Official product trailer (10.9 MB)
assets/
├── cosmocode-logo.png          # Existing square app emblem
├── banner-dark.svg             # README hero banner for GitHub dark theme
├── banner-light.svg            # README hero banner for GitHub light theme
├── social-preview.svg          # 1280x640 GitHub Social Preview source
└── screenshots/
    ├── workspace-en.png        # Main workspace (EN)
    ├── workspace-ru.png        # Main workspace (RU)
    ├── model-catalog-en.png    # Hugging Face catalog + speed/hardware filters (EN)
    ├── model-catalog-ru.png    # Model catalog (RU)
    ├── mcp-catalog-en.png      # MCP server catalog (EN)
    ├── mcp-catalog-ru.png      # MCP server catalog (RU)
    ├── library-en.png          # Document library / Personal notes / Obsidian tabs (EN)
    └── library-ru.png          # Document library (RU)
```

## 4. Recommended Media to Capture Next (First Public Release)

Already included in `README.md` / `README.ru.md` (1-to-1 EN & RU parity):
- Product trailer (`CosmoCode.mp4` in repository root — for GitHub's native inline video player, drag-and-drop `CosmoCode.mp4` into the GitHub README web editor to generate a `https://github.com/user-attachments/assets/...` URL)
- Main workspace (`workspace-en.png`, `workspace-ru.png`)
- Model catalog with speed forecasts and filters (`model-catalog-en.png`, `model-catalog-ru.png`)
- Document library & workspace tabs (`library-en.png`, `library-ru.png`)
- Obsidian vault + agentic mini-chat (`obsidian-vault-en.jpg`, `obsidian-vault-ru.jpg`)
- Document generation (`document-generation-en.jpg`, `document-generation-ru.jpg`)
- MCP & Skills catalogs (`mcp-catalog-en.png`, `mcp-catalog-ru.jpg`, `skills-catalog-en.jpg`, `skills-catalog-ru.jpg`)
- Context composition, token usage, speed & cost (`tokens-context-en.png`, `tokens-cost-en.png`, `tokens-context-ru.png`)
