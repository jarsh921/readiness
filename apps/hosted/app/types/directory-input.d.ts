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
