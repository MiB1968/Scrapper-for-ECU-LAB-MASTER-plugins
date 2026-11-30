import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../firebase';
import type { CsvDatabaseTree, CsvFilePreview, UserRole } from '../types/automotive';

interface Props {
  userRole: UserRole | null;
}

export function CsvDatabaseExplorer({ userRole }: Props) {
  const isAdmin = userRole === 'admin';
  const [tree, setTree] = useState<CsvDatabaseTree | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>('global_master_index.csv');
  const [preview, setPreview] = useState<CsvFilePreview | null>(null);
  const [loadingTree, setLoadingTree] = useState(true);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [searchFilter, setSearchFilter] = useState('');

  const loadTree = useCallback(async () => {
    setLoadingTree(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/csv-database/tree');
      if (!res.ok) throw new Error('Unable to load organized CSV database tree.');
      const data = await res.json();
      const loaded = data.tree as CsvDatabaseTree;
      setTree(loaded);
      if (loaded.brands.length > 0) {
        const firstBrand = loaded.brands[0];
        const initExpanded: Record<string, boolean> = {
          [`b:${firstBrand.brand}`]: true,
        };
        if (firstBrand.manufacturers.length > 0) {
          const firstMfg = firstBrand.manufacturers[0];
          initExpanded[`m:${firstBrand.brand}/${firstMfg.manufacturer}`] = true;
          if (firstMfg.models.length > 0) {
            initExpanded[
              `mo:${firstBrand.brand}/${firstMfg.manufacturer}/${firstMfg.models[0].model}`
            ] = true;
          }
        }
        setExpandedKeys((prev) => (Object.keys(prev).length === 0 ? initExpanded : prev));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load CSV database tree.');
    } finally {
      setLoadingTree(false);
    }
  }, []);

  const loadPreview = useCallback(async (relPath: string) => {
    setSelectedPath(relPath);
    setLoadingPreview(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/csv-database/preview?path=${encodeURIComponent(relPath)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Unable to preview CSV file.');
      setPreview(data.preview as CsvFilePreview);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to preview CSV file.');
      setPreview(null);
    } finally {
      setLoadingPreview(false);
    }
  }, []);

  useEffect(() => {
    void loadTree();
    void loadPreview('global_master_index.csv');
  }, [loadTree, loadPreview]);

  const handleRebuild = async () => {
    if (!isAdmin) return;
    setRebuilding(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await authFetch('/api/csv-database/rebuild', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Rebuild failed.');
      const rebuilt = data.tree as CsvDatabaseTree;
      setTree(rebuilt);
      setStatusMsg(
        `Rebuilt ${rebuilt.totalCsvFiles} CSV files (${rebuilt.totalRecords} records) under output/csv_database/.`
      );
      await loadPreview(selectedPath);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Rebuild failed.');
    } finally {
      setRebuilding(false);
    }
  };

  const toggleNode = (key: string) => {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const normalizedFilter = searchFilter.trim().toLowerCase();

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className="border border-[#1E293B] bg-[#111827] rounded-lg px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            Organized Automotive CSV Database
          </h3>
          <p className="text-xs text-slate-400 mt-0.5 font-mono">
            Brand / Manufacturer / Model / Year · Separate CSV per category + master_index.csv
            {tree ? ` · ${tree.totalCsvFiles} files · ${tree.totalRecords} records` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/csv-database/zip"
            className="px-3.5 py-1.5 text-xs font-semibold rounded bg-cyan-400 text-slate-950 hover:bg-cyan-300 transition-colors"
          >
            Download All CSVs (ZIP)
          </a>
          {isAdmin && (
            <button
              type="button"
              disabled={rebuilding}
              onClick={handleRebuild}
              className="px-3 py-1.5 text-xs font-medium rounded border border-[#334155] text-slate-200 hover:border-cyan-400 hover:text-cyan-300 disabled:opacity-50"
            >
              {rebuilding ? 'Rebuilding...' : 'Rebuild CSV Database'}
            </button>
          )}
        </div>
      </div>

      {(statusMsg || errorMsg) && (
        <div
          className={`px-4 py-2.5 text-xs rounded border ${
            errorMsg
              ? 'bg-rose-950/30 border-rose-800/60 text-rose-300'
              : 'bg-emerald-950/20 border-emerald-800/60 text-emerald-300'
          }`}
        >
          {errorMsg ?? statusMsg}
        </div>
      )}

      {/* Split Explorer: Left Folder Tree / Right Live CSV Table Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-4 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#1E293B] bg-[#0B0E17]/60">
            <input
              type="text"
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              placeholder="Filter brand, model, year, or CSV..."
              className="w-full px-2.5 py-1.5 text-xs font-mono bg-[#0B0E17] border border-[#1E293B] rounded text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="p-3 space-y-2 max-h-[600px] overflow-y-auto text-xs font-mono">
            {loadingTree ? (
              <div className="py-8 text-center text-slate-500">Scanning CSV directory tree...</div>
            ) : !tree ? (
              <div className="py-8 text-center text-slate-500">CSV database unavailable.</div>
            ) : (
              <>
                {tree.globalIndexFile && (
                  <button
                    type="button"
                    onClick={() => void loadPreview(tree.globalIndexFile!.relativePath)}
                    className={`w-full text-left px-2.5 py-2 rounded border transition-colors flex items-center justify-between ${
                      selectedPath === tree.globalIndexFile.relativePath
                        ? 'bg-cyan-950/30 border-cyan-500/70 text-cyan-300'
                        : 'border-[#1E293B] text-slate-200 hover:bg-[#1E293B]/40'
                    }`}
                  >
                    <span>global_master_index.csv</span>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {tree.globalIndexFile.rowCount} rows
                    </span>
                  </button>
                )}

                {tree.brands.map((brandNode) => {
                  const brandMatches =
                    !normalizedFilter ||
                    brandNode.brand.toLowerCase().includes(normalizedFilter) ||
                    brandNode.manufacturers.some(
                      (m) =>
                        m.manufacturer.toLowerCase().includes(normalizedFilter) ||
                        m.models.some(
                          (mo) =>
                            mo.model.toLowerCase().includes(normalizedFilter) ||
                            mo.years.some(
                              (y) =>
                                y.year.toLowerCase().includes(normalizedFilter) ||
                                y.files.some((f) =>
                                  f.fileName.toLowerCase().includes(normalizedFilter)
                                )
                            )
                        )
                    );
                  if (!brandMatches) return null;

                  const bKey = `b:${brandNode.brand}`;
                  const bOpen = Boolean(expandedKeys[bKey]) || Boolean(normalizedFilter);

                  return (
                    <div key={bKey} className="border border-[#1E293B] rounded bg-[#0B0E17]/40">
                      <button
                        type="button"
                        onClick={() => toggleNode(bKey)}
                        className="w-full text-left px-2.5 py-2 flex items-center justify-between text-slate-100 hover:bg-[#1E293B]/40"
                      >
                        <span>
                          {bOpen ? '▾ ' : '▸ '}
                          {brandNode.brand}
                        </span>
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          {brandNode.totalRecords} rec
                        </span>
                      </button>

                      {bOpen && (
                        <div className="pl-3 pr-2 pb-2 space-y-1.5">
                          {brandNode.manufacturers.map((mfgNode) => {
                            const mKey = `m:${brandNode.brand}/${mfgNode.manufacturer}`;
                            const mOpen = Boolean(expandedKeys[mKey]) || Boolean(normalizedFilter);
                            return (
                              <div key={mKey}>
                                <button
                                  type="button"
                                  onClick={() => toggleNode(mKey)}
                                  className="w-full text-left px-2 py-1 rounded text-slate-300 hover:bg-[#1E293B]/40 flex items-center justify-between"
                                >
                                  <span>
                                    {mOpen ? '▾ ' : '▸ '}
                                    {mfgNode.manufacturer}
                                  </span>
                                  <span className="text-[10px] text-slate-500">
                                    {mfgNode.totalRecords}
                                  </span>
                                </button>

                                {mOpen && (
                                  <div className="pl-3 space-y-1 mt-1">
                                    {mfgNode.models.map((modelNode) => {
                                      const moKey = `mo:${brandNode.brand}/${mfgNode.manufacturer}/${modelNode.model}`;
                                      const moOpen =
                                        Boolean(expandedKeys[moKey]) || Boolean(normalizedFilter);
                                      return (
                                        <div key={moKey}>
                                          <button
                                            type="button"
                                            onClick={() => toggleNode(moKey)}
                                            className="w-full text-left px-2 py-1 rounded text-slate-300 hover:bg-[#1E293B]/40 flex items-center justify-between"
                                          >
                                            <span>
                                              {moOpen ? '▾ ' : '▸ '}
                                              {modelNode.model}
                                            </span>
                                            <span className="text-[10px] text-slate-500">
                                              {modelNode.totalRecords}
                                            </span>
                                          </button>

                                          {moOpen && (
                                            <div className="pl-3 space-y-1.5 mt-1">
                                              {modelNode.years.map((yearNode) => (
                                                <div
                                                  key={yearNode.year}
                                                  className="border-l border-[#1E293B] pl-2 space-y-1"
                                                >
                                                  <div className="text-[11px] text-cyan-400/90 py-0.5">
                                                    {yearNode.year}/
                                                  </div>
                                                  {yearNode.files.map((file) => {
                                                    const isSelected =
                                                      selectedPath === file.relativePath;
                                                    return (
                                                      <button
                                                        key={file.relativePath}
                                                        type="button"
                                                        onClick={() =>
                                                          void loadPreview(file.relativePath)
                                                        }
                                                        className={`w-full text-left px-2 py-1 rounded flex items-center justify-between text-[11px] transition-colors ${
                                                          isSelected
                                                            ? 'bg-cyan-950/40 text-cyan-300 border border-cyan-500/50'
                                                            : 'text-slate-400 hover:text-slate-100 hover:bg-[#1E293B]/40'
                                                        }`}
                                                      >
                                                        <span className="truncate">
                                                          {file.fileName}
                                                        </span>
                                                        <span className="text-[10px] text-slate-500 ml-2 shrink-0 tabular-nums">
                                                          {file.rowCount}r
                                                        </span>
                                                      </button>
                                                    );
                                                  })}
                                                </div>
                                              ))}
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </div>

        {/* Right CSV Data Preview */}
        <div className="lg:col-span-8 border border-[#1E293B] bg-[#111827] rounded-lg overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#1E293B] bg-[#0B0E17]/60 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-mono text-cyan-300 break-all">{selectedPath}</div>
              {preview && (
                <div className="text-[11px] font-mono text-slate-400 mt-0.5 tabular-nums">
                  {preview.totalRows} total rows · {preview.headers.length} columns
                  {preview.truncated ? ' (showing first 100 rows)' : ''}
                </div>
              )}
            </div>
            <a
              href={`/api/csv-database/download?path=${encodeURIComponent(selectedPath)}`}
              className="px-3 py-1.5 text-xs font-mono rounded border border-[#334155] text-slate-200 hover:border-cyan-400 hover:text-cyan-300"
            >
              Download CSV
            </a>
          </div>

          <div className="flex-1 overflow-auto max-h-[600px]">
            {loadingPreview ? (
              <div className="p-8 text-center text-xs font-mono text-slate-500">
                Loading CSV preview...
              </div>
            ) : !preview ? (
              <div className="p-8 text-center text-xs font-mono text-slate-500">
                Select a CSV file from the directory tree to preview its contents.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs font-mono">
                <thead className="sticky top-0 bg-[#0B0E17] border-b border-[#1E293B]">
                  <tr>
                    {preview.headers.map((header) => (
                      <th
                        key={header}
                        className="py-2 px-3 text-[11px] text-slate-400 font-medium whitespace-nowrap border-r border-[#1E293B]/60 last:border-r-0"
                      >
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B]">
                  {preview.rows.map((row, rowIdx) => (
                    <tr key={rowIdx} className="hover:bg-[#1E293B]/30">
                      {preview.headers.map((header, colIdx) => {
                        const val = row[colIdx] ?? '';
                        return (
                          <td
                            key={header}
                            className="py-2 px-3 text-[11px] text-slate-200 max-w-[280px] truncate border-r border-[#1E293B]/40 last:border-r-0"
                            title={val}
                          >
                            {val || <span className="text-slate-600">null</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
