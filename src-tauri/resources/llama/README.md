# Optional llama.cpp runtime

Place a reviewed Windows llama-server.exe and its matching backend DLLs in this directory before packaging, or install them in the application's UserData/runtime/llama directory. Only trusted local runtime files belong here. Do not load executables from downloaded model directories.

The executable and adjacent DLLs must match the SHA-256 manifest compiled from src/llama-runtime.sha256. The initial pins are for the locally tested Windows x64 distribution of llama.cpp included with Ollama. Review and update the manifest from a trusted distribution before changing runtime builds. Validate dependencies and their licenses before distribution. No llama.cpp binaries are committed here.

If neither location has an executable, Windows can use a matching installed Ollama binary. COSMOCODE_DISABLE_OLLAMA_RUNTIME=1 disables that lookup. A failing integrity check never falls through to another executable. Existing Ollama tags continue using its HTTP API.
