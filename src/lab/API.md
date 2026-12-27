# Physics lab: module and wire contracts (working notes, removed before the PR)

Modules
- `src/lab/materials.ts`   MATERIALS: Record<MaterialId, Material>; resolveMaterial(print): Material; DEFAULT_PRINT; infillStiffness(infillPercent): number (0..1, relative to solid)
- `src/lab/voxelize.ts`    voxelize(mesh, print, {maxCells}): VoxelGrid; massProperties(grid, material, print): MassProperties
- `src/lab/faces.ts`       resolveFaces(mesh, selector): FaceRegion (throws UserError when nothing matches)
- `src/fea/solve.ts`       solveStress(mesh, setup, {onProgress}): StressResult (pure, synchronous)
- `src/fea/stress-service.ts` StressService.run(mesh, setup, {key, onProgress, signal}): Promise<StressResult>, one worker thread, cached; dispose()
- `src/physics/world.ts`   shared by server and page; takes the RAPIER module as an argument, imports only its types
- `src/physics/tests.ts`   headless stand / tip / push / drop on the server
- `src/physics/rapier.ts`  server only: loads assets/rapier/rapier.mjs

HTTP (all POST/PUT check Origin; JSON bodies up to 64 KB)
- GET  /lab/materials                 { materials: Material[], defaults: PrintSettings }
- GET  /lab/setup/:version            StressSetup
- PUT  /lab/setup/:version            StressSetup in and out (validated with zod); broadcast to all clients
- POST /lab/faces/:version            FaceSelector -> FaceRegion
- POST /lab/mass/:version             PrintSettings -> MassProperties
- POST /lab/stress/:version           202; runs the stored setup, progress over the WebSocket
- GET  /lab/stress/:version           binary StressField: "S3DS", u32 format 1, u32 vertices, u32 triangles,
                                      then f32 positions (3n), displacement (3n), stress (n), usage (n), u32 indices (3t)

WebSocket, server -> page
- { type: "stress-setup", version, setup: StressSetup }
- { type: "stress-status", version, status: StressStatus }
- { type: "show-mode", mode: "model" | "table" | "stress" }   (sent when the AI runs a force test)

MCP tools
- physics_test  { code|file, params, title, print?, test: "stand"|"tip"|"push"|"drop", ... }
- stress_test   { code|file, params, title, supports?, loads?, print?, ... }  omitted setup = what is set in the viewer
- stress_setup  read only: the current setup, last result and the material table
