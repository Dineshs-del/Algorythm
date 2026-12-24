import React from 'react';
import {
  parseChatMarkdown,
  type ChatInlineNode,
} from '../../shared/markdown.ts';

interface ChatMarkdownProps {
  content: string;
  streaming?: boolean;
}

function renderInlineText(text: string, keyPrefix: string): React.ReactNode {
  if (!text.includes('\n')) return text;
  const parts = text.split('\n');
  return parts.map((part, idx) => (
    <React.Fragment key={`${keyPrefix}_${idx}`}>
      {idx > 0 && <br />}
      {part}
    </React.Fragment>
  ));
}

function renderInlineNodes(nodes: ChatInlineNode[], keyPrefix: string): React.ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}_${idx}`;
    if (node.type === 'code') {
      return (
        <code
          key={key}
          className="rounded-md bg-[#F2DEC9] px-1.5 py-0.5 font-mono text-[12.5px] text-[#3B2112]"
        >
          {node.text}
        </code>
      );
    }
    if (node.type === 'bold') {
      return (
        <strong key={key} className="font-semibold text-[#3B2112]">
          {renderInlineNodes(node.children, key)}
        </strong>
      );
    }
    return <React.Fragment key={key}>{renderInlineText(node.text, key)}</React.Fragment>;
  });
}

export function ChatMarkdown({ content, streaming = false }: ChatMarkdownProps) {
  const blocks = parseChatMarkdown(content, { streaming });

  return (
    <div className="space-y-2 break-words">
      {blocks.map((block, idx) => {
        const key = `blk_${idx}`;
        if (block.type === 'code_block') {
          return (
            <div
              key={key}
              className="overflow-hidden rounded-2xl border border-[#4A2E1E]/20 bg-[#2C1A10] text-[#FDF2E9]"
            >
              {block.language && (
                <div className="border-b border-white/10 px-3 py-1 font-mono text-[11px] uppercase tracking-wide text-[#E7BE9B]">
                  {block.language}
                </div>
              )}
              <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12.5px] leading-relaxed">
                <code>{block.code}</code>
              </pre>
            </div>
          );
        }

        if (block.type === 'unordered_list') {
          return (
            <ul key={key} className="list-disc space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}_li_${itemIdx}`}>
                  {renderInlineNodes(item, `${key}_li_${itemIdx}`)}
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ordered_list') {
          return (
            <ol key={key} className="list-decimal space-y-1 pl-5">
              {block.items.map((item, itemIdx) => (
                <li key={`${key}_ol_${itemIdx}`}>
                  {renderInlineNodes(item, `${key}_ol_${itemIdx}`)}
                </li>
              ))}
            </ol>
          );
        }

        return (
          <p key={key} className="leading-relaxed">
            {renderInlineNodes(block.children, key)}
          </p>
        );
      })}
    </div>
  );
}
