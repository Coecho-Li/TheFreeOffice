/**
 * Self-authored SVG icon set for TheFreeOffice UI (original clean-room artwork).
 * No third-party icon fonts or assets; stroke icons inherit currentColor.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import type { ReactNode, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 20, children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export const IconLogo = ({ size = 28, ...p }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false" {...p}>
    <rect x="3" y="4" width="26" height="24" rx="6" fill="currentColor" opacity="0.14" />
    <path d="M8 10.5h10M8 15.5h7M8 20.5h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <path d="M21 10.5l3 2.5-3 2.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const IconWriter = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 3h8l4 4v14H6z" />
    <path d="M14 3v4h4M9 12h6M9 16h6M9 8h2" />
  </Svg>
);
export const IconCalc = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4" y="3" width="16" height="18" rx="2" />
    <path d="M4 9h16M10 9v12M15 13h2M15 17h2M7 13h.01M7 17h.01" />
  </Svg>
);
export const IconImpress = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M12 16v4M8 20h8M7 10l3-2 2 3 3-3 2 2" />
  </Svg>
);
export const IconPdf = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 3h8l4 4v14H6z" />
    <path d="M14 3v4h4M9 16v-4h1.5a1.5 1.5 0 010 3H9M15 16v-4h2" />
  </Svg>
);
export const IconFolder = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
  </Svg>
);
export const IconSave = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 3h11l3 3v15H5z" />
    <path d="M8 3v6h8V3M8 21v-6h8v6" />
  </Svg>
);
export const IconUndo = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 7L4 12l5 5" />
    <path d="M4 12h9a6 6 0 016 6v1" />
  </Svg>
);
export const IconRedo = (p: IconProps) => (
  <Svg {...p}>
    <path d="M15 7l5 5-5 5" />
    <path d="M20 12h-9a6 6 0 00-6 6v1" />
  </Svg>
);
export const IconPrint = (p: IconProps) => (
  <Svg {...p}>
    <path d="M7 8V3h10v5M7 17H5a2 2 0 01-2-2v-4a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2h-2" />
    <rect x="7" y="14" width="10" height="7" rx="1" />
  </Svg>
);
export const IconCut = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="6" cy="6" r="2.5" />
    <circle cx="6" cy="18" r="2.5" />
    <path d="M8 8l11 12M8 16L19 4" />
  </Svg>
);
export const IconCopy = (p: IconProps) => (
  <Svg {...p}>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" />
  </Svg>
);
export const IconPaste = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 4h6v3H9z" />
    <path d="M9 5.5H6a2 2 0 00-2 2V20a2 2 0 002 2h12a2 2 0 002-2V7.5a2 2 0 00-2-2h-3" />
    <path d="M8 12h8M8 16h5" />
  </Svg>
);
export const IconBold = (p: IconProps) => (
  <Svg {...p}>
    <path d="M7 4h5a4 4 0 010 8H7zM7 12h6a4 4 0 010 8H7z" />
  </Svg>
);
export const IconItalic = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10 4h7M7 20h7M14 4l-4 16" />
  </Svg>
);
export const IconUnderline = (p: IconProps) => (
  <Svg {...p}>
    <path d="M7 4v6a5 5 0 0010 0V4M5 20h14" />
  </Svg>
);
export const IconStrike = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 12h16M8 7a4 4 0 017-1M16 17a4 4 0 01-7 1" />
  </Svg>
);
export const IconAlignLeft = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h16M4 10h11M4 14h16M4 18h9" />
  </Svg>
);
export const IconAlignCenter = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h16M6.5 10h11M4 14h16M7.5 18h9" />
  </Svg>
);
export const IconAlignRight = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h16M9 10h11M4 14h16M11 18h9" />
  </Svg>
);
export const IconAlignJustify = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h16M4 10h16M4 14h16M4 18h16" />
  </Svg>
);
export const IconList = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="5" cy="7" r="1" fill="currentColor" />
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="5" cy="17" r="1" fill="currentColor" />
    <path d="M9 7h11M9 12h11M9 17h11" />
  </Svg>
);
export const IconNumberedList = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h1v3M4 12h1.5a1 1 0 010 2H4v2h2M10 7h10M10 13h10M10 19h10M4 18h1" />
  </Svg>
);
export const IconLink = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10 14a4 4 0 005.7 0l3-3A4 4 0 0013 5.3l-1 1" />
    <path d="M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1-1" />
  </Svg>
);
export const IconImage = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="8.5" cy="9" r="1.5" />
    <path d="M21 15l-5-5-8 8M3 17l4-4 3 3" />
  </Svg>
);
export const IconTable = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 10h18M3 15h18M9 4v16M15 4v16" />
  </Svg>
);
export const IconSparkles = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" />
    <path d="M18.5 14l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8zM5 15l.6 1.6L7.2 17l-1.6.6L5 19.2l-.6-1.6L2.8 17l1.6-.4z" />
  </Svg>
);
export const IconSearch = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="M15.5 15.5L21 21" />
  </Svg>
);
export const IconSettings = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 00.3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.6v.2h-4V21a1.7 1.7 0 00-1-1.6 1.7 1.7 0 00-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 00.3-1.9A1.7 1.7 0 003 14H2.8v-4H3a1.7 1.7 0 001.6-1 1.7 1.7 0 00-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 001.9.3A1.7 1.7 0 0010 3V2.8h4V3a1.7 1.7 0 001 1.6 1.7 1.7 0 001.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 00-.3 1.9 1.7 1.7 0 001.6 1h.2v4H21a1.7 1.7 0 00-1.6 1z" />
  </Svg>
);
export const IconClose = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);
export const IconChevronDown = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 9l6 6 6-6" />
  </Svg>
);
export const IconChevronLeft = (p: IconProps) => (
  <Svg {...p}>
    <path d="M15 5l-7 7 7 7" />
  </Svg>
);
export const IconChevronRight = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 5l7 7-7 7" />
  </Svg>
);
export const IconPlus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);
export const IconMinus = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12h14" />
  </Svg>
);
export const IconTrash = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
  </Svg>
);
export const IconEye = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);
export const IconLayout = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M3 9h18M9 9v11" />
  </Svg>
);
export const IconInfo = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5M12 8h.01" />
  </Svg>
);
export const IconSun = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Svg>
);
export const IconMoon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20 14.5A8 8 0 019.5 4 8.5 8.5 0 1020 14.5z" />
  </Svg>
);
export const IconGlobe = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a15 15 0 010 18M12 3a15 15 0 000 18" />
  </Svg>
);
export const IconUser = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0116 0" />
  </Svg>
);
export const IconDownload = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
  </Svg>
);
export const IconUpload = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 16V4M7 9l5-5 5 5M5 21h14" />
  </Svg>
);
export const IconMore = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
  </Svg>
);
export const IconCheck = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12l5 5L20 7" />
  </Svg>
);
export const IconMenu = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Svg>
);
export const IconSelectAll = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3" />
    <path d="M8 9h8M8 12h8M8 15h5" />
  </Svg>
);
export const IconA11y = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="4.5" r="1.5" fill="currentColor" />
    <path d="M5 8h14M12 8v6M12 14l-4 6M12 14l4 6" />
  </Svg>
);
export const IconFit = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
  </Svg>
);
export const IconRefresh = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20 11a8 8 0 10-2.3 5.7M20 4v7h-7" />
  </Svg>
);
export const IconSlideAdd = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M12 16v4M8 20h8M12 7v6M9 10h6" />
  </Svg>
);
export const IconFile = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 3h8l4 4v14H6z" />
    <path d="M14 3v4h4" />
  </Svg>
);
export const IconCase = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 17l4-10 4 10M4.5 13.5h5" />
    <path d="M13.5 17V7M13.5 10.5c.8-.8 4-1 4 1.5s-3.2 2.3-4 1.4v-2.9" />
  </Svg>
);

export const IconWholeWord = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7h4v10H4M20 7h-4v10h4M9 12h6" />
  </Svg>
);

export const IconRegex = (p: IconProps) => (
  <Svg {...p}>
    <path d="M16 7v10M11.5 9.5l9 5M20.5 9.5l-9 5" />
    <path d="M4 17l4-5M4 12l4 5" />
  </Svg>
);

export const IconEdit = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 20h4l10-10-4-4L4 16z" />
    <path d="M13.5 6.5l4 4M4 20l.5-4" />
  </Svg>
);
export const IconSuperscript = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 8l6 10M10 8L4 18" />
    <path d="M15 4h4v4h-4z" />
  </Svg>
);
export const IconSubscript = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 4l6 10M10 4L4 14" />
    <path d="M15 14h4v5h-4z" />
  </Svg>
);
export const IconIndent = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h16M11 10h9M11 14h9M4 18h16" />
    <path d="M4 10l4 2-4 2z" />
  </Svg>
);
export const IconOutdent = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h16M11 10h9M11 14h9M4 18h16" />
    <path d="M8 10l-4 2 4 2z" />
  </Svg>
);
export const IconSwap = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 8h13l-3-3M20 16H7l3 3" />
  </Svg>
);
export const IconSummarize = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 6h16M4 11h12M4 16h8M4 20h5" />
  </Svg>
);
export const IconStructure = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4" y="4" width="16" height="5" rx="1" />
    <rect x="4" y="12" width="7" height="8" rx="1" />
    <rect x="13" y="12" width="7" height="8" rx="1" />
  </Svg>
);
export const IconText = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 5h14M12 5v14M8 19h8" />
  </Svg>
);
export const IconShield = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z" />
    <path d="M9 12l2 2 4-4" />
  </Svg>
);
export const IconKey = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l8-8M16 7l3 3M14 9l2 2" />
  </Svg>
);
export const IconUsage = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 20V4M4 20h16" />
    <rect x="7" y="12" width="3" height="5" rx="0.5" />
    <rect x="12" y="8" width="3" height="9" rx="0.5" />
    <rect x="17" y="5" width="3" height="12" rx="0.5" />
  </Svg>
);
export const IconUsers = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2.5 20a6.5 6.5 0 0113 0" />
    <path d="M16 5.2a3.5 3.5 0 010 5.6M17.5 14.2A5.5 5.5 0 0121.5 20" />
  </Svg>
);
export const IconHistory = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 12a8 8 0 101.8-5L4 9" />
    <path d="M4 4v5h5M12 8v4l3 2" />
  </Svg>
);
