# Who Waits?

CV-P03-018 · Disaster Intelligence & Rescue Resource Coordination

In this simulated flood drill, a coordinator can preview who will receive help and who will wait before assigning either rescue team.

## Run locally

With Python 3.11 or newer, run the following from this folder.

```sh
./run.sh
```

Open [the field briefing](http://127.0.0.1:8000/) and select **Get started** to begin the four-step workflow. Choose **Guide me** any time for help. The briefing includes the [narrated walkthrough with on-screen captions](static/fixtures/who-waits-walkthrough.mp4) and a text transcript. The launcher installs dependencies on first use. Subsequent runs of the exercise, including the bundled 3D district, flat map, and labeled scout photos, work offline. The 3D view uses WebGL. Browsers without WebGL open the offline flat map automatically. Set `PORT` to change the local port.

## Judge walkthrough

1. Select **Get started** on the homepage to open a fresh drill. In **Review reports**, read the school report and its possible duplicate, then choose **Combine reports** or **Keep separate**. Compare the original messages, the conflicting counts, and the 18-point confidence increase from the independent parent observation.
2. The **Assign teams** step shows who would be left waiting. Boat-1 can reach the school in four simulated minutes and is the rooftop’s only option. The rooftop has a visible exercise countdown and verification flag.
3. Open **Check the bridge** and select **Request bridge photo**. After about two seconds, the labeled scout photo marks the crossing passable. The recommended plan sends Truck-1 to the school in six minutes and Boat-1 to the rooftop in eight. Force Boat-1 to the school to see the rooftop still waiting under that choice.
4. Use **Rehearse bridge outcomes** to compare both crossing assumptions against the same reports and team availability. This preview leaves the live dispatch state in place. Select **Approve recommended plan** and confirm. Alternatively, choose a team and record an override reason. In **Track response**, select an assigned incident and advance it through **In Progress** and **Resolved**. The decision history preserves the plan and outcome.
5. Open **Check the bridge** or follow **Explore the 3D district** from the briefing. Drag to orbit, scroll or pinch to zoom, and use the school, bridge, and rooftop close-ups to inspect individual structures. **Expand view** opens a larger model. Select a map label for evidence, or switch to **Flat map**. Try **Simulate incoming reports** or submit your own fictional report by clicking a point in either district view and optionally attaching a photo. Garbled coordinates and missing headcounts remain unknown.

## How to interpret the screen

- The urgency score weights danger, population and vulnerability independently of information confidence. A confirmed merge links the raw reports and preserves conflicting counts. An independent observation can add 18 confidence points.
- The countdown is a drill escalation timer. The route times and photo labels are exercise inputs. The bridge scout can update the simulation automatically, and a coordinator authorizes every assignment.
- Coverage compares both plans using the same snapshot. Mean time to assign is measured from intake to first approval. Reports combined is the share of raw reports consolidated. Priority check reports agreement with the labeled drill examples.
- The SQLite decision history is append-only through the application. A reset starts a separate run while preserving prior rows. Each browser has its own drill. Reload the dashboard to resume it, or return to the homepage and select **Get started** for a fresh run.

## Gemini and deployment

Set `GEMINI_API_KEY` to enable optional text and photo analysis. In Vercel, add it as a Production secret and redeploy. Use synthetic inputs when enabling it. Both district views use fictional aerial imagery. The interactive 3D view adds modeled buildings, bridge sections, and vehicles, using the aerial imagery as terrain. `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`. Headcounts come from the report text. If Gemini is unavailable, report intake uses offline rules, unfamiliar photos go to coordinator review, and the built-in scout photos still work. The optional OpenStreetMap layer uses an internet connection. [Gemini image understanding](https://ai.google.dev/gemini-api/docs/image-understanding) · [Leaflet](https://leafletjs.com/) · [Three.js](https://threejs.org/)

For Vercel, attach a private Blob store to the Flask project and let Vercel provision `BLOB_READ_WRITE_TOKEN`. Each browser’s drill is stored separately in private storage. The public demo can run without `GEMINI_API_KEY`.

For a persistent Flask server, use the commands below with this directory as the service root and place `DRILL_DB` on persistent storage.

```sh
pip install -r requirements.txt
gunicorn --bind "0.0.0.0:$PORT" 'app:create_app()'
```
