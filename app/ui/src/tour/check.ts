// Before a walkthrough starts: resolve every file it opens against the picked build, so a missing or encrypted one
// disables its card (with the reason) instead of failing halfway through.
import { entityHeader, resolveEntity } from '../api';
import { openTourChooser, startTour, tourById, type Tour } from './tour';

export interface TourCheck {
  files: Record<string, number>;
  /** Files the build lacks, each with why. */
  missing: { file: string; why: string }[];
}

export async function checkTour(tour: Tour, build: string): Promise<TourCheck> {
  const files: Record<string, number> = {};
  const missing: TourCheck['missing'] = [];
  for (const file of tour.needs) {
    const sno = await resolveEntity(build, file);
    if (sno === null) {
      missing.push({ file, why: 'not in this build' });
      continue;
    }
    const header = await entityHeader(build, sno);
    if (!header || header.status !== 'ok') {
      missing.push({ file, why: header?.status === 'encrypted' ? 'encrypted in this build' : 'not readable in this build' });
      continue;
    }
    files[file] = sno;
  }
  return { files, missing };
}

/** Checks a walkthrough and starts it; when the build lacks a file, opens the chooser (which says why). */
export async function launchTour(id: string, build: string | null, from = 0) {
  const tour = tourById(id);
  if (!tour) return;
  if (tour.quick || tour.needs.length === 0) {
    startTour(id, { from, build });
    return;
  }
  if (!build) {
    openTourChooser();
    return;
  }
  try {
    const check = await checkTour(tour, build);
    if (check.missing.length > 0) openTourChooser();
    else startTour(id, { from, build, files: check.files });
  } catch {
    openTourChooser();
  }
}
