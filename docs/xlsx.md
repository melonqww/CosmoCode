# Excel workbooks

CosmoCode reads and creates native .xlsx files through ExcelJS 4.4.0 (MIT). Formula evaluation uses fast-formula-parser 1.0.19 (MIT) with a bounded application layer. Dependency notices are recorded in legal/inventory.json and legal/licenses/. Legacy .xls and macro-enabled files are not supported.

## Reading

Attachments retain a typed index outside the model prompt. The model receives a sheet overview, then requests exact A1 ranges, searches or whole-range aggregates. Values, formulas, computed results and original cached values remain distinct. Unsupported formulas are reported explicitly; source files are never rewritten by reading. Project paths require file access and remain confined to connected folders.

Reads return bounded cell payloads (1600 characters for local models below 4B, 3200 otherwise), with continuation cursors for long values. Whole-range sum/average/min/max/count/counta run locally without streaming every cell through the model.

## Creation and calculation

create_spreadsheet accepts sheets containing row arrays, including the header row. Cells support text, finite numbers, booleans, blank values, ISO dates, hyperlinks, number formats and formula objects. Codes such as 0012 remain strings. Column widths, wrapped text, header filters and frozen headers are supported. Output is reopened and its saved formula results checked before the artifact is reported as verified. This verifies calculation and file integrity; it does not prove that a model selected the business formula requested by the user.

Supported functions: SUM, AVERAGE, MIN, MAX, COUNT, COUNTA, IF, IFERROR, IFNA, ROUND, ROUNDUP, ROUNDDOWN, ABS, AND, OR, NOT, SUMIF, COUNTIF, SUMPRODUCT, INDEX, MATCH, VLOOKUP, HLOOKUP, DATE, YEAR, MONTH, DAY, CONCAT, CONCATENATE, LEN, LEFT, RIGHT, MID, TRIM, LOWER, UPPER, ISBLANK, ISNUMBER, ISTEXT, TRUE, FALSE. MATCH currently requires exact literal matching with match_type 0. This is a tested subset, not a complete Excel calculation engine; named ranges, external links and array formulas are not evaluated.

Limits: 25 MiB input/output, 32 sheets, 200000 populated cells; creation supports up to 20000 rows and 200 columns per sheet. ZIP/XML expansion and calculation work have separate bounds. Native charts support column/bar/line/pie and up to 1000 points per one-column series. PivotTables currently support one row grouping and one numeric measure (sum/count/average/min/max), up to four pivots per workbook. Complex multi-axis pivots and arbitrary Excel features are outside this supported subset.

## Verification

npm run test:xlsx checks typed round-trips, independent expected formula results, both date systems, dependent recalculation, altered caches, large-range reading, source confinement and malformed packages. npm run test:xlsx-agent checks prompt isolation, local aggregates, artifact delivery and inference attachment conversion. Both belong to npm run test:regression.

## Design and advanced workbooks

Choose theme ocean, forest, plum, slate or amber. Set sheet.table=true for a native filterable Excel table; its first row must contain unique nonempty text headers. Sheet conditionalRules support numeric cell comparisons. Sheet validations support short literal dropdown lists and whole/decimal numeric bounds; these constraints are also enforced by targeted edits. Charts and pivot caches are native OOXML parts, not raster images.

Create a blank starter with template budget, inventory or project, language en/ru and optional theme. Each includes an input table, formulas, a dashboard and a linked native chart. Templates contain no invented business amounts. Custom workbooks can place charts on one sheet while referencing another. Print layout fits charts across page width.

## Exact edits, history and undo

Read a project path or generated documentId first. The overview includes sha256. Uploaded XLSX overviews also expose editDocumentId backed by an immutable stored copy of the upload. Call edit_spreadsheet with documentId/path, expectedSha256 and edits containing exact sheet/cell plus value OR formula. Optional expected/expectedFormula adds a cell-level precondition. A changed source or failed precondition is rejected. Editing always creates a new artifact; sources and previous versions stay unchanged.

Editing patches cell markup and recalculated caches in the original ZIP instead of serializing the complete workbook through ExcelJS. Unrelated worksheets, styles, images, tables and other parts retain their original bytes. Generated pivot summaries/caches and linked chart caches are refreshed; their references grow when the pivot gains groups. Unsupported foreign objects are retained and reported with refreshRequired and unrefreshedObjects so their cache refresh can be handled in Excel. Signed workbooks and shared/array-formula sheets require specialized editing; unsupported formula calculation fails explicitly.

Each edited artifact stores a verified source snapshot and bounded change history. read_spreadsheet with history:true and offset pages through change records. edit_spreadsheet with documentId, expectedSha256 and undo:true restores the complete source snapshot into another new artifact; originals remain available. Undoing that restoration redoes the change. Large values in history are shown as explicit previews; snapshots retain exact contents.

Run npm run test:xlsx-advanced for themes/templates, native object relationships, group aggregates, validation enforcement, targeted edits, source confinement, object preservation, upload handles, history and byte-exact undo. This test is part of the offline regression suite.

## CSV/TSV and PDF

Use convert_document for typed CSV/TSV imports, selected-sheet CSV/TSV exports and local PDF export. Uploaded CSV/TSV uses a bounded typed index outside the model prompt. See [local conversion](conversion.md) for formats and fidelity limits.
