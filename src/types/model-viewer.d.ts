import type { DetailedHTMLProps, HTMLAttributes } from 'react';

/** The `<model-viewer>` attributes `ModelViewer` sets. React attaches the lowercase event props as listeners of the custom element's own events. */
declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'model-viewer': DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
        class?: string;
        src: string;
        alt?: string;
        'camera-controls'?: string;
        'auto-rotate'?: string;
        onload?: (event: Event) => void;
        onerror?: (event: Event) => void;
      };
    }
  }
}
