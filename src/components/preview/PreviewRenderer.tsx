import type { FileEntry } from '../../types';
import { lazy, Suspense } from 'react';
import { getFileType } from '../../utils/fileType';
import { ExtraPreview } from './ExtraPreview';
import { CodePreview } from './CodePreview';
import { ImagePreview } from './ImagePreview';
import { SvgPreview } from './SvgPreview';
import { MarkdownPreview } from './MarkdownPreview';
import { MediaPreview } from './MediaPreview';
import { FolderPreview } from './FolderPreview';
const PdfPreview = lazy(() => import('./PdfPreview').then(module => ({ default: module.PdfPreview })));
const DocxPreview = lazy(() => import('./DocxPreview').then(module => ({ default: module.DocxPreview })));
const XlsxPreview = lazy(() => import('./XlsxPreview').then(module => ({ default: module.XlsxPreview })));
const MsgPreview = lazy(() => import('./MsgPreview').then(module => ({ default: module.MsgPreview })));
import { usePreviewVersion } from '../../hooks/usePreviewVersion';

interface Props {
  entry: FileEntry;
}

function formatSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

export function PreviewRenderer({ entry }: Props) {
  const version = usePreviewVersion(entry.path, entry.modified, entry.is_dir);
  return <Suspense fallback={<div style={{ padding: 16 }}>Loading preview…</div>}><PreviewContent key={entry.path} entry={entry} version={version} /></Suspense>;
}

function PreviewContent({ entry, version }: Props & { version: string }) {
  const fileType = getFileType(entry);
  if(!entry.is_dir){
    const kind=/\.(pptx|ppsx|pptm)$/i.test(entry.name)?'slides':
      /\.(zip|tar|tgz|tar\.gz|tar\.bz2|7z)$/i.test(entry.name)?'list_archive':
      /\.(arw|cr2|cr3|dng|nef|raf|orf|rw2|pef|srw)$/i.test(entry.name)?'raw_preview':'';
    if(kind)return <ExtraPreview key={version} path={entry.path} kind={kind}/>;
  }

  switch (fileType.kind) {
    case 'code':
      return <CodePreview path={entry.path} language={fileType.language} version={version} />;
    case 'image':
      return <ImagePreview path={entry.path} name={entry.name} version={version} />;
    case 'svg':
      return <SvgPreview path={entry.path} name={entry.name} version={version} />;
    case 'markdown':
      return <MarkdownPreview path={entry.path} version={version} />;
    case 'pdf':
      return <PdfPreview path={entry.path} version={version} />;
    case 'docx':
      return <DocxPreview path={entry.path} version={version} />;
    case 'xlsx':
      return <XlsxPreview path={entry.path} version={version} />;
    case 'msg':
      return <MsgPreview path={entry.path} version={version} />;
    case 'video':
      return <MediaPreview path={entry.path} name={entry.name} kind="video" mime={fileType.mime} version={version} />;
    case 'audio':
      return <MediaPreview path={entry.path} name={entry.name} kind="audio" mime={fileType.mime} version={version} />;
    case 'folder':
      return <FolderPreview entry={entry} />;
    case 'unknown':
      return (
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          justifyContent: 'center', height: '100%', gap: 8, color: 'var(--t3)',
        }}>
          <svg width="48" height="48" viewBox="0 0 16 16" fill="none" stroke="var(--t3)" strokeWidth="0.8">
            <path d="M4 1.5h5l3.5 3.5V14a1 1 0 01-1 1H4a1 1 0 01-1-1V2.5a1 1 0 011-1z" />
          </svg>
          <div style={{ fontSize: 13 }}>
            {(entry.extension || '').toUpperCase() || 'Unknown'} file
          </div>
          <div style={{ fontSize: 11 }}>{formatSize(entry.size)}</div>
          <div style={{ fontSize: 10, marginTop: 4 }}>No preview available</div>
        </div>
      );
  }
}
