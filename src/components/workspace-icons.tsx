const paths = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  research: "M21 21l-4.4-4.4 M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z",
  library: "M4 19V5a2 2 0 0 1 2-2h14v17H6a2 2 0 1 1 0-4h14 M8 7h8 M8 11h5",
  agent: "m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z M19 14v6 M16 17h6 M5 3v4 M3 5h4",
  arrow: "M4 12h15m-6-6 6 6-6 6",
  external: "M13 5h6v6 M19 5l-7 7 M19 14v5H5V5h5",
  globe: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20 M12 2a15 15 0 0 1 0 20 M12 2a15 15 0 0 0 0 20",
  link: "m10 13 4-4 M9 15l-1.5 1.5a3 3 0 0 1-4.2-4.2l4-4a3 3 0 0 1 4.2 0 M15 9l1.5-1.5a3 3 0 0 1 4.2 4.2l-4 4a3 3 0 0 1-4.2 0",
  report: "M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10zm0 0v7h7 M8 13h8 M8 17h5",
  chat: "M21 11a8 8 0 0 1-8 8H4l1.5-3A8 8 0 1 1 21 11Z M8 10h8 M8 14h5",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z M12 6v6l4 2",
  chevron: "m9 18 6-6-6-6",
  down: "m6 9 6 6 6-6",
  plus: "M12 5v14 M5 12h14",
  check: "m5 12 4 4L19 6",
  download: "M12 3v12 m-5-5 5 5 5-5 M4 16v4h16v-4",
  refresh: "M20 10a8 8 0 1 0-.6 6 M20 4v6h-6",
  logout: "M10 4H5v16h5 M10 12h11 m-4-4 4 4-4 4",
  key: "M14 10a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M13 13l7 7 M17 17l2-2",
  close: "m6 6 12 12 M18 6 6 18",
  alert: "M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20Z M12 7v5 m0 4h.01",
  pin: "M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  send: "m22 2-7 20-4-9-9-4 20-7Z M22 2 11 13",
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}
