/**
 * 文档与书摘批注导出服务
 */

import { parseTranslationOutput } from './alignmentEngine';
import { ClipItem } from '@/lib/db';

export function triggerBlobDownload(
  content: string,
  filename: string,
  mimeType = 'text/markdown;charset=utf-8;'
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function exportClipsAsMarkdown(params: {
  filename: string;
  clips: ClipItem[];
}): void {
  const { filename, clips } = params;
  if (!clips || clips.length === 0) return;

  const baseName = filename.replace(/\.pdf$/i, '');
  let md = `# 《${baseName}》研读书摘与批注\n\n`;
  md += `> 共收录 ${clips.length} 处摘录 | 导出时间: ${new Date().toLocaleString()}\n\n---\n\n`;

  clips.forEach((c, idx) => {
    md += `### 摘录 ${idx + 1}（第 ${c.pageNumber} 页）\n\n`;
    md += `> ${c.text.replace(/\n/g, '\n> ')}\n\n`;
    if (c.note && c.note.trim()) {
      md += `**研读批注**：${c.note.trim()}\n\n`;
    }
    md += `*记录于: ${new Date(c.createdAt).toLocaleString()}*\n\n---\n\n`;
  });

  triggerBlobDownload(md, `${baseName}_研读书摘.md`);
}

export function exportTranslationsAsMarkdown(params: {
  filename: string;
  translationCache: Record<number, string>;
}): void {
  const { filename, translationCache } = params;
  const sortedPages = Object.keys(translationCache || {})
    .map(Number)
    .sort((a, b) => a - b);

  if (sortedPages.length === 0) return;

  const baseName = filename.replace(/\.pdf$/i, '');
  let mdContent = `# 学术译文汇编: ${baseName}\n\n`;

  sortedPages.forEach(page => {
    const { cleanMarkdown } = parseTranslationOutput(translationCache[page]);
    mdContent += `### 第 ${page} 页\n\n`;
    mdContent += `${cleanMarkdown}\n\n---\n\n`;
  });

  const minPage = sortedPages[0];
  const maxPage = sortedPages[sortedPages.length - 1];
  const targetFilename = `${baseName}_Pages_${minPage}_to_${maxPage}.md`;
  triggerBlobDownload(mdContent, targetFilename);
}

export function formatClipsForClipboard(clips: ClipItem[]): string {
  if (!clips || clips.length === 0) return '';
  return clips
    .map((c, i) => {
      const notePart = c.note?.trim() ? `\n批注: ${c.note.trim()}` : '';
      return `【摘录 ${i + 1}】(P.${c.pageNumber}):\n${c.text}${notePart}\n`;
    })
    .join('\n---\n\n');
}
