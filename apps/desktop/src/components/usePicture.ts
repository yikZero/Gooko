import { useEffect, useState } from "react";

/** The picture in `file`, upright: null while it is read, and `failed` when it cannot be. */
export function usePicture(file: File): { readonly bitmap: ImageBitmap | null; readonly failed: boolean } {
  const [read, setRead] = useState<{ readonly file: File; readonly bitmap: ImageBitmap | null }>();
  useEffect(() => {
    let live = true;
    createImageBitmap(file).then(
      (bitmap) => (live ? setRead({ file, bitmap }) : bitmap.close()),
      () => live && setRead({ file, bitmap: null }),
    );
    // One that is shown is not closed: a page that was hidden draws it when it comes back, before it is read again.
    return () => {
      live = false;
    };
  }, [file]);
  const current = read?.file === file ? read : undefined;
  return { bitmap: current?.bitmap ?? null, failed: current?.bitmap === null };
}
