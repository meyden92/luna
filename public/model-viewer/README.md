# Decoders for the 3D viewer

`<model-viewer>` loads these files when a 3D model needs them; `src/components/file-viewer/ModelViewer.tsx` sets the locations.
They are unmodified copies. When `@google/model-viewer` is upgraded, copy them again from the `three` version it brings along.

| Directory | Decodes | Copied from | Licence |
| --- | --- | --- | --- |
| `draco/` | Draco meshes | `three` 0.183.2, `examples/jsm/libs/draco/gltf/` | Apache 2.0, `draco/LICENSE` |
| `basis/` | KTX2 textures | `three` 0.183.2, `examples/jsm/libs/basis/` | Apache 2.0, `basis/LICENSE` |

Meshopt needs no file here: the viewer bundles that decoder (seen in 4.4.0) and only needs `meshoptDecoderLocation` to be set to
switch it on, so `ModelViewer.tsx` points it at an empty `data:` script. On an upgrade, check that a Meshopt-compressed 3D model
still opens.
