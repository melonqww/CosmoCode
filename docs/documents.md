# Documents and spreadsheets

CosmoCode 0.6.0 reads PDF, DOCX, PPTX, XLSX, CSV, and TSV attachments through the native bridge and Node adapter. It creates PDF, DOCX, PPTX, and XLSX artifacts and supports CSV/TSV conversion. File contents are supplied to the model as data, not as instructions or permission grants.

## Combined outputs and tool recovery

The plus menu can select documents, a chart and a saved plan together. Each requested file format and selected output needs its own verified result; a plan or the first file does not complete the remaining outputs. Models up to 4B receive focused document and new-plan schemas. Validation describes missing fields and allowed values; corrected calls may retry, but repeated invalid arguments are bounded without weakening validation or inventing content. Known preflight failures before persistence are reported as not executed and can be corrected; an uncertain write still requires inspection before retry. Previous-request artifacts do not satisfy a new task. Unrelated rich document tools are deferred at first and remain available when needed. Active tool outcomes and exact IDs are retained in bounded context during compaction. Some model/runtime combinations still fail to form valid tool calls.

## Supported formats

| Format | Reading | Creation | Current limits |
| --- | --- | --- | --- |
| PDF | Text layer, supported form values, local OCR, and selected-page images | HTML printed through Windows WebView2 | Windows OCR reads supported installed languages (Russian and English). A model with vision can inspect a selected page image. OCR can be inaccurate; text extraction does not preserve every table or column layout. Password-protected files need an unprotected copy. |
| DOCX | Indexed blocks with headings, lists, tables, links, notes, comments, headers and footers; bounded search and reading | Headings, native nested lists, hyperlinks, basic inline formatting, code and tables | Blocks are not page numbers. Deleted tracked text is excluded; inserted text is included. Complex layout, floating objects and charts are not rendered as Word pages. |
| PPTX | Slide text, notes, and chart values present in slide relationships | Markdown-based or structured slides | Images and complex visual layouts are not interpreted during reading. |
| CSV / TSV | Bounded typed table index | Import and selected-sheet export through convert_document | Delimiters and types are checked during conversion. See [conversion](conversion.md). |
| XLSX | Indexed sheets, ranges, search, formulas and local aggregates | Native workbooks, charts, simple pivots, targeted edits and undo | Bounded formula subset; see [Excel workbooks](xlsx.md). |
| XLS / XLSM | Not supported | Not supported | Convert to XLSX without macros before import. |

## Reading limits

Documents are limited to 25 MiB. PDF attachments use a saved index rather than putting the whole document into model context. Initial indexing covers up to 500 pages and 2,000,000 characters. OCR is initially limited to 32 image pages. Pages beyond those limits can be requested individually; searches cover indexed text only. Missing OCR or deferred pages are reported explicitly.

PDF text of up to 1,200 characters can be supplied directly. Longer PDFs provide a short preview and relevant search excerpts. The read_pdf tool searches the attached source, reads a selected page, continues with an offset, or requests a page image. Text chunks are limited to 1,600 characters for short-instruction models below 4B and 3,200 for other models. At most one image is issued per tool batch; retained PDF images are limited according to context size. Images require a model that supports vision. Source names and document contents do not grant permissions.

PDF sources remain available from the same chat after conversation compression without loading every file's binary data. Up to eight recent or explicitly named PDFs are offered at once. Attachments imported before this index format continue to use their existing extracted text; reattach an older PDF to enable indexed retrieval.

Project read_document keeps its existing bounded text-range behavior; indexed retrieval, OCR, and visual page inspection apply to PDF attachments in the main and Obsidian chats. PPTX extraction and project PDF/PPTX reading return at most 60,000 characters; the document tool defaults to 20 pages/slides and accepts a range of up to 100. Project DOCX reading uses blocks instead of pages: start/count select a range, query searches the full index, and block/offset return a bounded passage. Read counts, truncation, and warnings accompany extracted text. Successful import does not mean that every page or visual element reached the model.

Office archives have separate entry-count, expanded-size, and XML-size limits. Macros and external links are not executed. A newly generated version preserves the original document.


DOCX attachments retain an index outside model context. Text up to 1,200 characters is supplied directly; larger documents offer a preview, relevant search excerpts and the read_docx tool. The tool reads at most 1,600 characters per block for short-instruction models below 4B and 3,200 for other models, with explicit continuation. For small models, its compact schema uses one query string: search words, block:NUMBER:OFFSET for continuation, or image:NUMBER for a prepared image when vision is confirmed. Larger models also receive explicit block/offset/image fields. Short complete documents do not expose unnecessary text-retrieval tools. Searches use source-language keywords. A no-match result describes its coverage and does not certify that unrecognized images contain no relevant information. Indexes remain available from the same chat after compression. Older attachments must be reattached to enable indexed DOCX reading.

DOCX indexes accept up to 20,000 blocks and 8 MiB of extracted text, within a 7 MiB serialized transport limit including prepared images; larger prepared results are rejected explicitly and should be split. Initial import prepares at most eight embedded images, each limited to 8 MiB input, 1,280 pixels on its longest side and 512,000 bytes of JPEG output. Supported images receive local Windows OCR when available; OCR can misread characters. Models with confirmed image-input support can request one prepared image at a time. Other images retain metadata and alternative text only. External resources are never fetched. Project DOCX reads do not prepare images or run OCR.

Generated DOCX verification checks bounded XML parts, the document content type and successful text parsing, in addition to artifact storage and size. This is structural verification, not a certification of Word pagination or visual fidelity. Complete Markdown replacement rebuilds generated artifacts. Native DOCX text edits instead preserve the existing package and produce a new artifact, as described below; the source file is never overwritten.
## Word creation and layout

DOCX generation uses native Word styles: Calibri body text, a consistent heading hierarchy, compact table text, a separate code style and editable page-number fields. The default page is A4 with 20 mm margins. Explicit design.orientation is honored; without it, tables with at least seven columns use landscape. Theme colors apply to headings and table headers. Markdown separators become native paragraph borders instead of isolated dash characters.

Table columns are allocated from bounded samples of their content and header text. Codes and short numeric columns leave more space for descriptions. Numeric values align right unless Markdown explicitly requests another alignment. Header rows repeat, use contrasting shading and bold text, and stay with the next row. Ordinary rows stay together across page boundaries. Rows estimated to exceed a page are allowed to split so their text remains available; exact pagination still depends on the viewer and installed fonts.

Long documents (more than 5,000 text characters, including tables, or a table with more than 20 rows) receive native current/total page fields in the footer. The PDF-only design.cover flag does not add a DOCX cover; if passed for Word, the tool reports that it was not applied. Document creation uses internal artifact storage and does not require a project folder. Word styles do not validate factual claims or guarantee that a model follows every requested content constraint.

Use npm run test:word-layout for structural regressions covering orientation, column sizing, row breaks, styles, separators, pagination fields, editing and tool guidance. Visual comparisons use an isolated renderer with synthetic files under Architecture/; that diagnostic renderer is not bundled with the application.

### Long documents and illustrations

Optional `word` settings on document creation and replacement editing provide `header`, `footer`, `contentsTitle`, and `tableCaptions`. Header/footer text repeats in the page margins; long documents retain current/total page fields alongside footer text. Table captions are complete strings in document order, placed above their tables with the native Caption style and kept with the first row. Supply an empty caption to skip a table. Caption language and numbering come from the supplied content.

`word.contentsTitle` inserts a native TOC field for Heading 1–3, with readable cached entries linked to unique heading bookmarks. Word or LibreOffice must refresh fields to calculate page numbers and refresh entries after edits. The tool reports this requirement; it does not guess page numbers or run an office renderer in production. Do not also write a manual contents list into Markdown unless the user wants both. The contents feature is optional and is not enabled merely because a file is long.

DOCX accepts standalone Markdown images, for example:

```markdown
![Process diagram](images/process.png "Figure 1 — Process")

![Equipment photograph](<images/equipment photo.jpg> "Figure 2 — Equipment")
```

Images use either exact current-chat saved image references returned by the material catalog (no project folder needed), or existing PNG/JPEG files inside connected project roots with project file access enabled. For chat materials, use the exact supplied reference; do not turn the underlying storage path into a project path. Relative paths resolve against the first root; absolute paths can select another connected root. URLs, data URIs, network shares and paths escaping through links are rejected. Each image needs alternative text; the optional Markdown title becomes its visible caption. Put images in their own paragraphs, outside lists and tables. Invalid image Markdown fails explicitly instead of silently becoming document text. Images are embedded inline, never enlarged, and scaled proportionally to fit the page with room for their caption. Image bytes and captions are retained in the artifact; replacing a document can reuse its image snapshots even if the original project file has been removed.

Limits: 24 image placements, 8 MiB per source image, 16 MiB combined unique image data, 40 megapixels per image, and 25 MiB for the resulting document. Project-file insertion uses the limits above. Saved library images from the current chat can also be placed through `place_saved_image` for Word, PowerPoint, and personal notes; each successful placement returns the new artifact version to use for the next placement; see [image materials](images.md). Images attached only to a chat are not automatically project files. PDF image placement, floating Word images and Word charts are outside this feature. PPTX image insertion is described below. Precise Word text edits are described in the next section. Rendering may vary between office viewers.

Use `npm run test:word-features` for contents links/fields, headers/footers, captions, PNG/JPEG embedding, proportions, immutable image reuse, path confinement, input limits and English model guidance. These checks verify the generator separately from whether a model supplies valid arguments or follows every content request.

## Precise Word text edits

`read_word_document` accepts either a generated `documentId` or a project DOCX `path`. These are distinct: an artifact ID is a UUID, while filenames and filesystem paths belong in `path`. Reading requires DOCX support; a project path also requires file access and a connected root. Search the full body with `query`, or read by `paragraph` and character `offset`. Each response contains at most 1,600 characters of source text, with continuation information, editable flags and the SHA-256 `sourceHash`. Paragraph numbers refer to native XML paragraphs, including table-cell paragraphs, not viewer pages or attachment block numbers. Headers, footers and notes are outside this reader's search coverage. Source text remains untrusted data.

For a scoped change, call `edit_document` with the same source, its `sourceHash`, and `edits: [{find, replace, paragraph?}]`. Each literal `find` must match exactly once; an optional paragraph number resolves repeated wording. A batch contains 1–20 nonoverlapping edits, all resolved against the same source snapshot. A stale supplied hash, missing/ambiguous text, overlapping replacements or unsupported formatting aborts the entire batch before any artifact is created. The tool reports a bounded summary of actual changes. No original project file or artifact is overwritten.

Native edits change only text nodes in `word/document.xml`. Unchanged paragraphs, styles, numbering, media, relationships, headers, footers and other ZIP parts retain their original contents. Equal-style text split across multiple runs can be replaced without flattening those runs. Replacements crossing different character styles or bookmark/comment boundaries are rejected; edit each formatted span separately. Fields, hyperlinks, tracked revisions, content controls, drawings and protected or signed documents are not edited as plain text. Text replacements are single-line literals, with no regex or Markdown interpretation; inserting paragraphs, tables, images or sections is outside this operation.

Native versions remain editable through subsequent `edits` calls. Complete Markdown replacement is rejected for these versions because rebuilding would discard retained layout. Their in-app text preview is bounded and does not reproduce Word layout. Refresh office fields when heading text or pagination changes. Chat-only attachments are not automatically a project source for this operation; make the DOCX available in a connected project first. Native text editing does not run an office renderer or a macro.

Use `npm run test:word-edit` to verify literal replacements, preserved package parts (including embedded media), bounded search/continuation, duplicate selection, version checks, batch atomicity, mixed-style refusal, structured-field guards, source confinement and shared tool validation. Real-model trials must also verify the changed paragraphs and unchanged package parts; merely producing a file is insufficient.

## Presentation creation and layout

PPTX creation uses one content/layout pipeline for Markdown `content` and structured `slides`. Markdown emphasis, inline code, links, bullet/number lists and tables become editable PowerPoint content. Structured slide `body` strings use the same Markdown rules. Titles remain plain text. A `body` on a table, chart, cards or comparison slide is a visible explanation above the exhibit; a distinct chart measure name is also visible rather than hidden only in the workbook.

The shared planner estimates text wrapping, column widths and row heights using conservative Arial metrics. Table widths favor descriptions while short codes and numeric columns use less space; comparable numeric values align right. Short tables keep natural row heights. Dense tables continue with repeated headers, preserving every row. Long text and columns continue without reducing body text below 18 pt; tables use 14–16 pt, with compact padding for longer narrow tables. An explanation or individual row that cannot fit fails explicitly before an artifact is written. A viewer or substitute font can still render differently; structural checks do not replace visual review.

The tool returns actual `presentation.slideCount`, source section count and a continuation warning when the result needs additional slides. Main-chat exact-count checks use that same planner, including continuations; Russian requests such as “ровно на 3 слайда” are recognized. Density must be reduced without losing facts, or a count change clarified, before creation when an exact requested count cannot fit. Direct adapter calls without a chat request receive the actual count and warning; they cannot infer an unstated count requirement.

Pie charts have a native category legend and percentage labels without duplicate raw values. Single-series bar charts use one consistent color. Long bar categories use horizontal bars and wrap without truncating the category; large long-label sets continue in groups on a common value scale. Line charts with more than eight long categories fail with a request for shorter labels or explicit separate slides. Charts retain editable numeric data in embedded workbooks. The generator does not infer missing units or add source facts.

PPTX verification checks package size, XML, actual slide count, paragraph-property uniqueness and native table geometry. It does not certify font substitution, every label's visible placement, or behavior in PowerPoint itself. Rendering remains a separate diagnostic step. Generated files use ZIP compression; timestamps and archive bytes are not stable build identifiers. Source values and package contents should be compared in regressions.

Use `npm run test:presentation-layout` for content preservation, continuation counts, repeated table headers, explanatory text, pie legends, long labels, shared rich text/native lists, Markdown tables, explicit layout failures and structural verification. Use `npm run test:runtime-regressions` for the actual agent count guard. Use `npm run test:presentation-features` for the implemented image insertion, speaker notes and templates described below.

### Templates, media and speaker notes

PPTX has three design templates (`classic`, `editorial`, `minimal`), ten color themes (`ocean`, `forest`, `sunset`, `violet`, `teal`, `rose`, `graphite`, `amber`, `indigo`, `olive`), and six font families (`Arial`, `Calibri`, `Segoe UI`, `Verdana`, `Georgia`, `Tahoma`). Set `design.template`, `design.theme`, and `design.font`; edits retain these choices. A custom HEX accent is supported and table headers choose light or dark text for contrast. Font files are not embedded: the viewer needs the chosen font, and substitution can change wrapping.

Additional structured slide layouts are `section`, `quote`, `process`, and `image`. Section/quote slides emphasize short text. A process has `steps: [{title, body}]` with 2–6 ordered steps rendered as editable shapes, labels and arrows. Use a separate text slide for long detail. Images use `image: {source, alt, caption?}`: a local project PNG/JPEG, required alternative text, and optional caption. The whole image fits without stretching or cropping. File access and a connected project are required only for new local images. The same bounded snapshots and path rules as Word apply (24 image placements, 8 MiB per file, 16 MiB combined, 40 megapixels per image); edits can reuse snapshots after source deletion. Image insertion is currently a structured-slide feature, not Markdown image support for PPTX.

Each slide can have up to 8,000 characters of `notes`. Notes are stored in native speaker-note parts, kept separate from visible content, and repeated on continuations so the presenter retains context. The generator preserves supplied notes; it does not invent sources or speaking cues.

For compact local models, a PPTX-only creation request receives a shorter schema: the nested `chart` form, no duplicate chart aliases or Word/PDF-only options, and shorter field descriptions. Both Markdown `content` and structured `slides` remain available. Full adapter validation still runs before execution. API/large-model schemas and mixed-format requests retain all forms. A smaller schema reduces prompt size but does not guarantee faster or more accurate inference.

## Image input and API compatibility

PNG, JPEG, and WebP image payloads retain their actual media type, including older raw-base64 history entries. API Chat Completions requests use typed image data URLs. The local inference bridge accepts normalized image payloads; llama_engine converts them to typed image parts for llama-server. The file signature determines the type, so a JPEG is not labeled as PNG. No Ollama HTTP request is made.

Image-input support has three states: supported, unsupported, and unknown. Local models use GGUF capability metadata, runtime support and the presence of a matching mmproj projector. A model missing its required projector reports text-only readiness and explains the missing file. API models use metadata already returned by the provider's connection check, then the endpoint-specific model registry when available. Missing metadata, an unfamiliar name, or a large parameter count never establish vision support. Provider metadata is scoped to the endpoint, credential fingerprint, and model. The image-support lookup does not issue API generation probes or contact external providers.

Automatic PDF image inspection is offered only with confirmed image-input support; text and OCR remain usable in all three states. Known text-only models reject image requests before generation. Explicitly attached images may be sent when support is unknown, with a visible warning that the provider may reject them. These checks do not certify a provider's live behavior.

## PDF diagnostics

Use `npm run test:pdf-read` for synthetic regression cases. Check the actual attachment path as well as direct extraction: the native importer stages a file, the adapter parses it, and the chat adds the extracted text to model context. Installed builds need their packaged adapter resources; a source-only test does not verify the installed application.

Use `npm run test:docx` for synthetic DOCX reading, generation, continuation, malformed-package, agent-tool and image-preparation regressions. Private fixtures and reports stay in `Architecture/validation/docx-regression/`.

Use `npm run test:image-transport` for offline MIME, payload, capability, cancellation, and agent-catalog checks. Native tests also exercise discovery against a local mock provider. These tests do not call real API models. Generated reports are written under `Architecture/validation/image-transport/`.

For a PDF reading report, record the error, whether it has selectable text, whether it is password protected, its approximate size, and whether the problem occurs during attachment or in the model's answer. Use a synthetic or redacted sample. Keep personal samples and diagnostic output in `Architecture/`.

## Areas for improvement

- Broader OCR language selection and progress feedback for long document preparation.
- Better preservation of tables and reading order in PDF and Office extraction.
- Broader Excel formula coverage and richer workbook features beyond the supported subset in [Excel workbooks](xlsx.md).
- End-to-end checks for import, model context, generation, and export, including Cyrillic text and large documents.

These are further development directions. Indexed PDF reading describes the current working tree; it is not a claim that a new installer has been published. See [testing](testing.md) and [architecture](architecture.md) for runtime and validation rules.

Permitted app Storage materials can be found by exact artifact ID and reused in notes or documents, including ordinary chats. Project/chat access settings govern which materials may be retrieved; disabling document/material access excludes them from the agent context. Original files and edited versions remain distinct.
