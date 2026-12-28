# ImageCropper

Generated from the source beside it and installed with it, so the two match.

A dialog for cropping a photo to a shape before it is used: drag the photo (or move it the way the arrow keys point) to choose what shows in the frame, zoom with the slider (or Plus and Minus), and Save hands the cropped image to `onCrop` as a `File`, ready for a form or an upload. The frame is a rectangle of `aspect`, or a circle for a profile photo. It always opens as a centered dialog, so dragging the photo never drags the dialog away.

```tsx
import { ImageCropper } from "@/components/ouro/image-cropper/image-cropper";

<ImageCropper open={file !== null} onOpenChange={(open) => !open && setFile(null)} image={file} shape="circle" onCrop={upload} />
```

- Use `ImageField` with `crop` instead to pick a photo and crop it in one field, and `FileField` for files that need no cropping.

Props (* is required):
- aspect: number = 1. The crop's width divided by its height: `1` square, `16 / 9` wide.
- image*: File | Blob | string | null. The image to crop: a `File` from a picker, a `Blob`, or a URL the page may read pixels from (same origin or CORS).
- labels: ImageCropperLabels. The words it shows and says.
- onCrop*: (file: File) => void. Called with the cropped image, as a `File`, when the person saves. The dialog then closes.
- onError: ((reason: ImageCropperFailure) => void). Called when the image cannot be opened or the crop cannot be saved. The cropper shows and announces `labels.openError` or `labels.saveError` itself; close it or offer another image.
- onOpenChange*: (open: boolean) => void. Called when it opens or closes: after Save, Cancel, Escape or the close button.
- open*: boolean. Whether the cropper's dialog is open.
- outputWidth: number = 1024. The saved image's width in pixels; its height follows `aspect`.
- shape: "rect" | "circle" = "rect". `circle` shows a round frame for a profile photo; the saved image is still the square around it.
- title: string = "Crop photo". The dialog's title.
- type: "image/jpeg" | "image/png" | "image/webp" = "image/jpeg". The saved image's format.

```ts
type ImageCropperFailure = "open" | "save";
interface ImageCropperLabels {
  /** @default "Save" */
  save?: string | undefined;
  /** @default "Cancel" */
  cancel?: string | undefined;
  /** The zoom slider's label. @default "Zoom" */
  zoom?: string | undefined;
  /** The crop area's name for screen readers. @default "Photo to crop" */
  area?: string | undefined;
  /** How to move the photo, read with the crop area. @default "Drag the photo, or move it with the arrow keys, to choose what shows. Plus and minus zoom." */
  instructions?: string | undefined;
  /** Shown and announced when the browser cannot open the image. @default "The browser can't read this file as a photo. Choose a JPEG or PNG photo instead." for a `File` or `Blob`; for a URL, "The browser didn't load the photo at this address: it is missing, blocked, or not a photo the browser can read. Choose another photo." */
  openError?: string | undefined;
  /** Shown and announced when the browser cannot save the crop; Save can be tried again. @default "The browser didn't turn the crop into a file. Press <save label> to try again, or choose another photo." */
  saveError?: string | undefined;
}
```
