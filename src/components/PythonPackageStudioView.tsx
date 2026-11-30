import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import React, { useEffect, useState } from 'react';

interface PackageFileEntry {
  relativePath: string;
  folder: string;
  sizeBytes: number;
}

export const PythonPackageStudioView: React.FC = () => {
  const [files, setFiles] = useState<PackageFileEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('main.py');
  const [fileContent, setFileContent] = useState<string>('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    fetch('/api/python-package/files')
      .then((r) => r.json())
      .then((d) => {
        const list = (d.files ?? []) as PackageFileEntry[];
        setFiles(list);
        if (list.length > 0 && !list.some((f) => f.relativePath === 'main.py')) {
          setSelectedPath(list[0].relativePath);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedPath) return;
    setLoadingFile(true);
    fetch(`/api/python-package/file?path=${encodeURIComponent(selectedPath)}`)
      .then((r) => r.json())
      .then((d) => setFileContent(d.content ?? ''))
      .catch(() => setFileContent('# Unable to load file content.'))
      .finally(() => setLoadingFile(false));
  }, [selectedPath]);

  const installSnippet = `unzip automotive_knowledge_scraper.zip && cd automotive_knowledge_scraper
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
pytest -v tests/
python main.py query "2ZR-FE CKP sensor resistance"`;

  const handleCopyCmd = async () => {
    try {
      await navigator.clipboard.writeText(installSnippet);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // Ignore clipboard restrictions
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Download Strip */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            Python 3.11+ Modular Scraper & RAG Ingestion Package
          </h2>
          <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
            Includes complete executable modules for robots.txt enforcement, per-domain adaptive rate limiting, conditional ETag caching, BeautifulSoup4 extractors, JSON Schema Draft 2020-12 validators, SQLite offline job queue, Pytest suite, and live exported JSON/JSONL datasets.
          </p>
        </div>

        <a
          href="/api/python-package/download"
          download="automotive_knowledge_scraper.zip"
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-950 bg-cyan-400 hover:bg-cyan-300 rounded-md transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" /> Download Python Package (.zip)
        </a>
      </div>

      {/* Technical Workflow Diagram & Quickstart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 border border-[#1E293B] bg-[#111827] rounded-lg p-4 space-y-2">
          <h3 className="text-xs font-semibold text-slate-200">Technical Pipeline Workflow</h3>
          <pre className="text-[11px] font-mono text-cyan-200/90 bg-[#070A12] border border-[#1E293B] rounded p-3 overflow-x-auto leading-relaxed">
{`Authorized URL ─▶ SQLite Job Queue ─▶ robots.txt & Crawl-Delay ─▶ Per-Domain Rate Limiter
                                                                          │
  RAG Chunks (JSONL) ◀─ Knowledge Indexer ◀─ Conflict & Dedup Audit ◀─ Draft 2020-12 Validator
         │                                                                ▲
         ▼                                                                │
  AutoElectric Lab Pro Local AI / Hybrid Q&A ◀──── Zero-Fabrication BS4 Extractors (null unknowns)`}
          </pre>
        </div>

        <div className="lg:col-span-5 border border-[#1E293B] bg-[#111827] rounded-lg p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200">Local CLI & Pytest Execution</h3>
            <button
              type="button"
              onClick={handleCopyCmd}
              className="inline-flex items-center gap-1 text-xs text-cyan-400 hover:text-cyan-300"
            >
              {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCmd ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="text-[11px] font-mono text-slate-300 bg-[#070A12] border border-[#1E293B] rounded p-3 overflow-x-auto leading-relaxed">
            {installSnippet}
          </pre>
        </div>
      </div>

      {/* Split-Pane Source Code Browser */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E293B] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">Package Modules</h3>
            <span className="text-xs font-mono tabular-nums text-slate-400">{files.length} files</span>
          </div>
          <div className="divide-y divide-[#1E293B] max-h-[560px] overflow-y-auto">
            {files.map((f) => {
              const active = selectedPath === f.relativePath;
              return (
                <button
                  key={f.relativePath}
                  type="button"
                  onClick={() => setSelectedPath(f.relativePath)}
                  className={`w-full text-left px-3.5 py-2 text-xs font-mono flex items-center justify-between gap-2 transition-colors ${
                    active ? 'bg-[#151D2E] text-cyan-300' : 'text-slate-300 hover:bg-[#131B2B]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 truncate">
                    <FileCode2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="truncate">{f.relativePath}</span>
                  </span>
                  <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                    {(f.sizeBytes / 1024).toFixed(1)} KB
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-8 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E293B] flex items-center justify-between">
            <span className="text-xs font-mono text-cyan-300">
              automotive_knowledge_scraper/{selectedPath}
            </span>
          </div>
          <div className="p-4 bg-[#070A12]">
            {loadingFile ? (
              <div className="text-xs text-slate-500 font-mono">Loading module...</div>
            ) : (
              <pre className="text-xs font-mono text-slate-300 overflow-x-auto max-h-[560px] leading-relaxed">
                {fileContent}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
