import { reorganize, type ReorganizationInput } from "./reorganization";

self.onmessage = ({ data }: MessageEvent<ReorganizationInput>) => {
  self.postMessage(reorganize(data));
};
