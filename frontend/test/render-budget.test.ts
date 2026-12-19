import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * The markdown renderer's speed budget on hostile input, in CPU time.
 *
 * The web UI e2e used to time this in Chrome (under 4 s of wall time), which a loaded
 * machine can exceed with a linear renderer. Here the same input is rendered in Node with a
 * minimal DOM and measured with `process.cpuUsage`, which other processes do not inflate.
 * The e2e still checks that the page renders it, loses no text and makes no links.
 */

class FakeNode {
  readonly children: FakeNode[] = [];
  readonly attrs: Record<string, string> = {};
  className = '';
  constructor(
    readonly tag: string,
    readonly text = '',
  ) {}
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) this.children.push(typeof n === 'string' ? new FakeNode('#text', n) : n);
  }
  appendChild(node: FakeNode): FakeNode {
    this.children.push(node);
    return node;
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  get textContent(): string {
    return this.tag === '#text' ? this.text : this.children.map((c) => c.textContent).join('');
  }
  count(tag: string): number {
    return (this.tag === tag ? 1 : 0) + this.children.reduce((sum, c) => sum + c.count(tag), 0);
  }
}

(globalThis as unknown as { document: unknown }).document = {
  createElement: (tag: string) => new FakeNode(tag),
  createTextNode: (text: string) => new FakeNode('#text', text),
};
const { renderMarkdown } = await import('../src/render');

/** The web UI e2e's notes/hostile.md: 150,000 "[", 20,000 "**" and 200 javascript: links. */
const HOSTILE = '['.repeat(150000) + '\n\n' + '**'.repeat(20000) + '\n\n' + '[label](javascript:window.__pwned=9)'.repeat(200);

test('hostile markdown renders in linear time: under 1 s of CPU, no text lost, no links', () => {
  const before = process.cpuUsage();
  const node = renderMarkdown(HOSTILE) as unknown as FakeNode;
  const used = process.cpuUsage(before);
  const ms = (used.user + used.system) / 1000;
  assert.ok(ms < 1000, `rendering took ${ms.toFixed(0)} ms of CPU`);
  assert.equal(node.count('a'), 0, 'javascript: links are never links');
  const text = node.textContent;
  assert.ok(text.includes('['.repeat(1000)), 'the brackets stay as text');
  assert.ok(text.includes('javascript:window.__pwned=9'), 'the link targets stay as text');
});
