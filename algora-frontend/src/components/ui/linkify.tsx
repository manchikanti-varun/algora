'use client';
import { ExternalLink } from 'lucide-react';
import { linkParts } from '@/lib/linkify';
/**
 * Plain text with web addresses turned into links that open in a new tab. Text is rendered by React, never as HTML.
 * Use for anything people write themselves, such as course and chapter descriptions.
 */
export function LinkifiedText({ text }: { text: string }) {
  return <>{linkParts(text).map((part, index) => part.href
    ? <a key={index} href={part.href} target="_blank" rel="noopener noreferrer nofollow"
        className="break-all font-medium text-accent-fg underline decoration-accent-line underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2">
        {part.text}<ExternalLink size={12} aria-hidden className="ml-0.5 inline align-[-1px]" /><span className="sr-only"> (opens in a new tab)</span>
      </a>
    : part.text)}</>;
}
