# Local document conversion

CosmoCode converts documents locally using existing bundled JavaScript libraries and the application's WebView2 PDF printer. Users do not install or download LibreOffice, Microsoft Office or a separate converter. WebView2 remains the application's existing Windows runtime requirement. No cloud conversion service or external Office process is used.

Audio export is a separate feature: see [Audio](audio.md) for the optional existing system FFmpeg and managed audio export.

## Supported pairs

- DOCX, PPTX and XLSX to PDF through the local HTML/SVG renderer.
- PDF to editable DOCX by reflowing extracted text/OCR. This does not reconstruct tables, images or exact Word layout.
- PDF to PPTX, or PDF to DOCX with mode visual: one proportionally fitted page image per slide/section. Individual text and chart elements are not editable.
- UTF-8 CSV/TSV to XLSX. Columns remain text unless explicit types select number/date/boolean. Header row remains text. Codes such as 0012 retain leading zeros. Delimiters comma, semicolon and tab; quoted multiline fields and BOM are supported.
- XLSX to CSV/TSV: select one sheet; supported formulas recalculate, then cell values are exported. Formatting/objects/formulas are not retained in delimited text. Formula-like text is prefixed with an apostrophe by default; warnings report actual affected cells. protectFormulas:false explicitly selects literal text export.

## Model interface

convert_document accepts a connected project path (requires files access) OR an existing documentId UUID, plus format. It always creates a new artifact. Uploaded DOCX/PDF/CSV/TSV sources expose conversionDocumentId in their overviews; XLSX uses its editDocumentId. PPTX attachments include a conversion documentId in extracted metadata. Original files are never overwritten. Content is converted by code, not rewritten by the model.

PDF exports return pendingPdf from the adapter. The Rust host validates the artifact manifest and HTML before WebView2 printing, applies the appropriate page dimensions, verifies the PDF signature/size and updates the artifact before reporting success. Pending manifests must resolve without requiring the final PDF binary; completed artifact export still requires the file. CSV/TSV artifacts use the same open/save flow as other documents.

## Fidelity and bounds

This is a supported local renderer, not a complete Microsoft Office layout engine. DOCX is reflowed with text, lists, tables and supported inline images; pagination, fields, wrapping and advanced sections can differ. PPTX renders explicit shape positions, text, supported images, tables and common cached bar/line/pie charts; master layouts, groups, effects, external media and unsupported objects may differ or be omitted with warnings. XLSX prints visible sheet cells, basic formatting, merges and supported charts; it does not reproduce arbitrary Excel print settings or objects. Source languages are preserved.

Input/output limit is 25 MiB. Office ZIP expansion is bounded. PPTX/PDF reconstruction supports at most 80 pages/slides; partial PDF indexes are rejected. XLSX PDF output supports at most 30 columns, 20000 rows and 200000 visited cells. CSV/TSV supports at most 200 columns, 20000 rows and 200000 cells. UTF-8 decoding is strict. Protected or malformed documents fail explicitly. Scanned editable PDF reconstruction uses available Windows OCR; visual mode does not require OCR.

## Checks

Run npm run test:conversions for parser/typing, fidelity of control facts, immutable sources, path confinement, source format controls and embedded Office media. Optional CONVERSION_RENDERED_TESTS=1 also checks reconstruction from independently rendered PDFs when the local validation fixtures exist. This is a local integration option, not a release dependency. The offline regression suite runs the deterministic checks.

Native regression: cargo test --manifest-path src-tauri/Cargo.toml --lib --offline pending_pdf_manifest_resolves_before_binary_exists. Visual validation and local Qwen runs belong in ignored Architecture/ and are not shipped.
