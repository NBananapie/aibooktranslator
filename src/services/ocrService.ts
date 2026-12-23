/**
 * PDF 页面离屏 Canvas 捕获工具（服务于 Gemini 视觉公式 OCR 与 Gemini Live 1 实时页面快照）。
 */

import type { PDFPageProxy } from 'pdfjs-dist';

/**
 * 渲染高清 PNG Base64（用于扫描文献与复杂公式视觉 OCR）
 */
export async function capturePageCanvasAsBase64(
  page: PDFPageProxy,
  scale = 1.8
): Promise<string> {
  if (!page) throw new Error('PDF 页面对象不存在');
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D 上下文初始化失败');

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: context, viewport, canvas }).promise;
  return canvas.toDataURL('image/png');
}

/**
 * 渲染轻量 JPEG Base64（控制体积 < 80 KiB，供 Gemini Live 1 实时看图讲公式/架构图使用）
 */
export async function capturePageCanvasAsCompactJpeg(
  page: PDFPageProxy,
  maxWidth = 960,
  quality = 0.72
): Promise<string> {
  if (!page) throw new Error('PDF 页面对象不存在');
  const baseViewport = page.getViewport({ scale: 1.0 });
  const scale = Math.min(1.6, maxWidth / Math.max(1, baseViewport.width));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D 上下文初始化失败');

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: context, viewport, canvas }).promise;
  return canvas.toDataURL('image/jpeg', quality);
}
