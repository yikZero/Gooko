// Lazy-loaded wrapper around ImageLightbox so the 795-line lightbox + dock/motion/actions stay out of the startup bundle.
import type { ComponentProps } from "react";
import { lazyView } from "../lazyView.tsx";
import type { ImageLightbox as ImageLightboxType, LightboxImage } from "./ImageLightbox.tsx";

export type { LightboxImage };

const LazyLightbox = lazyView(() => import("./ImageLightbox.tsx").then((m) => m.ImageLightbox));

export function ImageLightbox(props: ComponentProps<typeof ImageLightboxType>) {
  if (!props.open) return null;
  return <LazyLightbox {...props} />;
}
