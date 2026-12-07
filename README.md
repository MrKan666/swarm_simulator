# Swarm Simulator

An interactive browser simulator for a self-organizing drone swarm. Each drone follows local separation, alignment, and cohesion rules; the interface exposes live parameters, connectivity, sensing, collision, and polarization metrics. Drones or connected groups can also be selected and steered manually.

## Run locally

Requirements: Node.js 20.19+ and npm.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite. Use **Start/Pause** to control time, change parameters in the left panel, and inspect groups and metrics on the right. Select drones, choose **Take Control**, then click the map to set a destination.

## Checks

```bash
npm run lint
npm run build
```

This repository contains only the interactive simulator. Experiment manifests, batch collectors, generated datasets, reports, and result files are intentionally excluded.
