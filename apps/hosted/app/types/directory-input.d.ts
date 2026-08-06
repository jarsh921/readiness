import "react";

// webkitdirectory/directory are non-standard but broadly supported (Chrome,
// Edge, Firefox, Safari) attributes on <input type="file"> that let someone
// select a whole folder — not part of React's built-in typings.
declare module "react" {
  interface InputHTMLAttributes<T> extends HTMLAttributes<T> {
    webkitdirectory?: string;
    directory?: string;
  }
}

// The File System Access API's directory-walking methods (Chrome/Edge
// only) aren't in TypeScript's bundled lib.dom.d.ts as of this project's TS
// version — augment the handful of members we actually use rather than
// pulling in a whole @types package for it.
declare global {
  interface FileSystemDirectoryHandle {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  }

  interface Window {
    showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandle>;
  }
}
