import fs from 'fs';
import JSZip from 'jszip';
import path from 'path';
import { getAllRagChunks, getAllRecords } from './database';

const PYTHON_ROOT = path.resolve(process.cwd(), 'automotive_knowledge_scraper');

export interface PackageFileEntry {
  relativePath: string;
  folder: string;
  sizeBytes: number;
}

function walkFiles(dir: string, base: string, results: PackageFileEntry[]): void {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '__pycache__' || entry.name === '.venv') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, base, results);
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).replace(/\\/g, '/');
      const parts = rel.split('/');
      results.push({
        relativePath: rel,
        folder: parts.length > 1 ? parts[0] : 'root',
        sizeBytes: fs.statSync(full).size,
      });
    }
  }
}

export function listPythonPackageFiles(): PackageFileEntry[] {
  const files: PackageFileEntry[] = [];
  walkFiles(PYTHON_ROOT, PYTHON_ROOT, files);
  return files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

export function readPythonPackageFile(relativePath: string): { path: string; content: string } {
  if (!relativePath || relativePath.includes('\0')) {
    throw new Error('Invalid file path.');
  }
  const normalized = path.resolve(PYTHON_ROOT, relativePath);
  // Strict path confinement check preventing directory traversal
  if (!normalized.startsWith(PYTHON_ROOT + path.sep)) {
    throw new Error('Access denied: requested path escapes package root.');
  }
  if (!fs.existsSync(normalized) || !fs.statSync(normalized).isFile()) {
    throw new Error('Requested package file not found.');
  }
  return {
    path: path.relative(PYTHON_ROOT, normalized).replace(/\\/g, '/'),
    content: fs.readFileSync(normalized, 'utf-8'),
  };
}

export async function buildPythonPackageZipBuffer(): Promise<Buffer> {
  const zip = new JSZip();
  const rootFolder = zip.folder('automotive_knowledge_scraper');
  if (!rootFolder) {
    throw new Error('Failed to initialize ZIP archive.');
  }

  const files = listPythonPackageFiles();
  for (const f of files) {
    const { content } = readPythonPackageFile(f.relativePath);
    rootFolder.file(f.relativePath, content);
  }

  // Ensure every Python subpackage has an __init__.py inside the downloadable ZIP
  const subpackages = ['config', 'scraper', 'extractors', 'validators', 'storage', 'queue', 'ai_ingestion', 'tests'];
  for (const pkg of subpackages) {
    const initRel = `${pkg}/__init__.py`;
    if (!files.some((f) => f.relativePath === initRel)) {
      rootFolder.file(initRel, '');
    }
  }

  // Include live exported SQLite sample JSON dataset and RAG JSONL chunks in output/
  const records = getAllRecords();
  const chunks = getAllRagChunks();
  rootFolder.file('output/automotive_knowledge_bundle.json', JSON.stringify(records, null, 2));
  rootFolder.file(
    'output/rag_chunks.jsonl',
    chunks.map((c) => JSON.stringify(c)).join('\n') + (chunks.length > 0 ? '\n' : '')
  );
  rootFolder.file('logs/.gitkeep', '');

  return await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
