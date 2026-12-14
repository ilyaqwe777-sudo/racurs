// Pick a package the photographer can deliver within the displayed slot.
export function startingPackage(profile, slot) {
  const availableMinutes = slot?.minutes ?? Infinity;
  return profile.packages
    .filter(item => item.duration <= availableMinutes)
    .reduce((best, item) => item.price < best.price ? item : best);
}

export const galleryLimit = 250;
export const extraLimit = item => Math.min(200, Math.max(0, galleryLimit - item.photos));
export const minimumMinutes = profile => Math.min(...profile.packages
  .filter(item => item.photos <= galleryLimit).map(item => item.duration));
