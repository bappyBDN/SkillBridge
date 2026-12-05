/* Line icons for the live interview call bar (24px grid, currentColor, no dependency). */

function Svg({ children, size = 22 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
         strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export const MicIcon = () => (
  <Svg>
    <rect x="9" y="2.5" width="6" height="12" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3.5M8.5 21.5h7" />
  </Svg>
);

export const MicOffIcon = () => (
  <Svg>
    <path d="M15 9.5V5.5a3 3 0 0 0-5.7-1.3M9 9v2.5a3 3 0 0 0 4.9 2.3" />
    <path d="M19 11a7 7 0 0 1-1.2 3.9M5 11a7 7 0 0 0 10.9 5.8M12 18v3.5M8.5 21.5h7M3 3l18 18" />
  </Svg>
);

export const CameraIcon = () => (
  <Svg>
    <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
    <path d="M15.5 10.5 21 7.5v9l-5.5-3" />
  </Svg>
);

export const CameraOffIcon = () => (
  <Svg>
    <path d="M10 6h3a2.5 2.5 0 0 1 2.5 2.5v3l5.5-3.5v9M15.5 15.5A2.5 2.5 0 0 1 13 18H5a2.5 2.5 0 0 1-2.5-2.5v-7A2.5 2.5 0 0 1 5 6M3 3l18 18" />
  </Svg>
);

export const ScreenShareIcon = () => (
  <Svg>
    <rect x="2.5" y="4" width="19" height="13" rx="2" />
    <path d="M8 21h8M12 17v4M12 13.5V7.5M9.5 10 12 7.5l2.5 2.5" />
  </Svg>
);

export const StopShareIcon = () => (
  <Svg>
    <rect x="2.5" y="4" width="19" height="13" rx="2" />
    <path d="M8 21h8M12 17v4M9.5 8l5 5M14.5 8l-5 5" />
  </Svg>
);

export const TranscriptIcon = () => (
  <Svg>
    <path d="M20.5 15a2 2 0 0 1-2 2H8l-4.5 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2Z" />
    <path d="M7.5 8h9M7.5 12h6" />
  </Svg>
);

export const ShieldIcon = () => (
  <Svg>
    <path d="M12 21.5s7.5-3.5 7.5-9.5V5.5L12 2.5l-7.5 3V12c0 6 7.5 9.5 7.5 9.5Z" />
    <path d="M12 8v4.5M12 16h.01" />
  </Svg>
);

export const EndCallIcon = () => (
  <Svg size={24}>
    <path d="M3.2 14.6c-.6-.6-.6-1.6.1-2.2 4.9-4 12.5-4 17.4 0 .7.6.7 1.6.1 2.2l-1.7 1.7a1.3 1.3 0 0 1-1.7.1l-2-1.5a1.3 1.3 0 0 1-.5-1v-1.7a10 10 0 0 0-5.8 0v1.7c0 .4-.2.8-.5 1l-2 1.5a1.3 1.3 0 0 1-1.7-.1Z" />
  </Svg>
);

export const CheckIcon = ({ size = 16 }) => (
  <Svg size={size}><path d="m5 12.5 4.5 4.5L19 7.5" /></Svg>
);

export const RefreshIcon = ({ size = 16 }) => (
  <Svg size={size}><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16M20 20v-4h-4" /></Svg>
);

export const LeaveIcon = ({ size = 16 }) => (
  <Svg size={size}><path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14M10 16.5 5.5 12 10 7.5M5.5 12H15" /></Svg>
);

export const ReturnIcon = ({ size = 16 }) => (
  <Svg size={size}><path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14M10.5 7.5 15 12l-4.5 4.5M15 12H4" /></Svg>
);

export const AlertIcon = ({ size = 16 }) => (
  <Svg size={size}><path d="M10.3 3.9 2.4 17.5A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0ZM12 9v4.5M12 17h.01" /></Svg>
);

export const UserIcon = ({ size = 16 }) => (
  <Svg size={size}><circle cx="12" cy="8" r="4" /><path d="M4 20.5a8 8 0 0 1 16 0" /></Svg>
);
