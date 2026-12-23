import React from 'react';
import { describe, expect, it } from 'vitest';
import {
  formatPageRanges,
  getLookaheadPagesToPreload,
  isLookaheadWindowCached,
  parsePageRangeInput,
} from './pageRanges';
import { buildLiveWebSocketUrl, mergeDtoIntoCachedPaper, parseSseLines } from './apiClient';
import { extractPlainTextSkippingMath } from '@/components/reader/MarkdownPane';

describe('formatPageRanges', () => {
  it('returns fallback page when input is empty', () => {
    expect(formatPageRanges([], 7)).toBe('P.7');
  });

  it('formats single and contiguous pages cleanly', () => {
    expect(formatPageRanges([42])).toBe('P.42');
    expect(formatPageRanges([43, 41, 42, 42])).toBe('P.41–43');
  });

  it('compresses multiple disjoint segments with ellipsis suffix when exceeding maxSegments', () => {
    expect(formatPageRanges([10, 11, 12, 15])).toBe('P.10–12, 15');
    expect(formatPageRanges([10, 11, 15, 18, 19, 25])).toBe('P.10–11, 15 等');
  });
});

describe('parsePageRangeInput', () => {
  it('parses comma/space separated single pages and hyphen/tilde ranges within bounds', () => {
    expect(parsePageRangeInput('40-43, 46，50~51', 60)).toEqual([40, 41, 42, 43, 46, 50, 51]);
  });

  it('clamps reversed or out-of-bounds ranges and enforces maxCount', () => {
    expect(parsePageRangeInput('5-3, 98-105', 100)).toEqual([3, 4, 5, 98, 99, 100]);
    expect(parsePageRangeInput('1-100', 200, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it('ignores invalid tokens gracefully', () => {
    expect(parsePageRangeInput('abc, 0, -4, 12', 50)).toEqual([12]);
  });
});

describe('getLookaheadPagesToPreload & isLookaheadWindowCached', () => {
  it('limits preload candidates strictly to the lookahead window without scanning past cached pages', () => {
    const cache = { 85: '已译85', 86: '已译86' };
    expect(getLookaheadPagesToPreload(84, 179, 2, cache)).toEqual([]);
    expect(isLookaheadWindowCached(84, 179, 2, cache)).toBe(true);
  });

  it('returns only uncached pages within the window and reports false when any is missing', () => {
    const cache = { 85: '已译85', 87: '已译87' };
    expect(getLookaheadPagesToPreload(84, 179, 4, cache)).toEqual([86, 88]);
    expect(isLookaheadWindowCached(84, 179, 4, cache)).toBe(false);
  });

  it('handles disabled preload or last page safely', () => {
    const cache = { 10: '已译10' };
    expect(getLookaheadPagesToPreload(9, 10, 2, cache)).toEqual([]);
    expect(isLookaheadWindowCached(9, 10, 2, cache)).toBe(true);
    expect(isLookaheadWindowCached(10, 10, 2, cache)).toBe(false);
    expect(isLookaheadWindowCached(5, 10, 0, cache)).toBe(false);
  });
});

describe('ADK SSE parser & KaTeX math AST guard', () => {
  it('parses chunked SSE frames and preserves incomplete trailing line', () => {
    const events: Record<string, unknown>[] = [];
    const rem1 = parseSseLines(
      'data: {"type":"tool_call","name":"search_paper_pages"}\n\ndata: {"type":"text_del',
      ev => events.push(ev)
    );
    expect(events).toEqual([{ type: 'tool_call', name: 'search_paper_pages' }]);
    expect(rem1).toBe('data: {"type":"text_del');

    const rem2 = parseSseLines(`${rem1}ta","delta":"核心推导 [P.4]"}\n\n`, ev => events.push(ev));
    expect(rem2).toBe('');
    expect(events).toHaveLength(2);
    expect(events[1]).toEqual({ type: 'text_delta', delta: '核心推导 [P.4]' });
  });

  it('skips KaTeX subtree when extracting plain text for clip highlighting', () => {
    const tree = [
      '损失函数定义为 ',
      React.createElement('span', { className: 'katex' }, 'L(\\theta) = \\sum x_i'),
      '，其中参数收敛。',
    ];
    expect(extractPlainTextSkippingMath(tree)).toBe('损失函数定义为 ，其中参数收敛。');
  });

  it('merges DTO into cached record and builds live ws url cleanly', () => {
    const merged = mergeDtoIntoCachedPaper({
      id: 'p1',
      fingerprint: 'fp1',
      title: 'Attention Is All You Need',
      filename: 'attention.pdf',
      authors: ['Ashish Vaswani'],
      abstract: 'Transformer architecture',
      sourceUrl: 'https://arxiv.org/abs/1706.03762',
      tags: ['arXiv', 'cs.CL'],
      readingStatus: 'reading',
      totalPages: 15,
      lastReadPage: 4,
      lastReadTime: 100,
      toc: [],
      glossary: {},
      translatedPageCount: 2,
      clipCount: 1,
      createdAt: 90,
      updatedAt: 100,
    });
    expect(merged.translations).toEqual({});
    expect(buildLiveWebSocketUrl({ paperId: 'p1', sessionId: 's1', voice: 'Fola' })).toContain(
      'paperId=p1&sessionId=s1&voice=Fola'
    );
  });
});
