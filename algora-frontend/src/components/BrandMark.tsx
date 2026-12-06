import Image from 'next/image';
import { cx } from './ui';
/*
 * CodeEdge brand images (public/brand). Each comes in a light-theme and a dark-theme version; globals.css shows the one that
 * matches the active theme (the theme menu choice, or the system setting when it is "System"). Source artwork, at full size,
 * is kept next to them: light_/dark_logo_full, _angular (the mark) and _wordmark.
 */
const MARK = { light: '/brand/codeedge-mark-light.png', dark: '/brand/codeedge-mark-dark.png' };
const LOGO = { light: '/brand/codeedge-logo-light.png', dark: '/brand/codeedge-logo-dark.png' };
// The full logo files are 610x160 (light) and 614x160 (dark); both are drawn at the same height.
const LOGO_RATIO = 612 / 160;
function Themed({ src, width, height, alt, priority }: { src: { light: string; dark: string }; width: number; height: number; alt: string; priority?: boolean }) {
  return (
    <>
      <Image src={src.light} alt={alt} width={width} height={height} priority={priority} className="brand-light" />
      <Image src={src.dark} alt={alt} width={width} height={height} priority={priority} className="brand-dark" />
    </>
  );
}
/** The mark alone (square). Used where space is tight: the collapsed sidebar. `alt` is empty when a visible name is next to it. */
export function BrandMark({ large = false, alt = '' }: { large?: boolean; alt?: string }) {
  const size = large ? 48 : 32;
  return <span aria-hidden={alt ? undefined : true} className={cx('inline-flex shrink-0', large ? 'size-12' : 'size-8')}><Themed src={MARK} width={size} height={size} alt={alt} /></span>;
}
/** Mark and "CodeEdge" wordmark together, at the given height in pixels. The image carries the product name for screen readers. */
export function BrandLogo({ height = 32, priority }: { height?: number; priority?: boolean }) {
  return <span className="inline-flex shrink-0"><Themed src={LOGO} width={Math.round(height * LOGO_RATIO)} height={height} alt="CodeEdge" priority={priority} /></span>;
}
