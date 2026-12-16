// Bascule vers unlag.fr/admin : l'administration vit désormais sur le site. Tant qu'elle n'y est pas
// encore en ligne, l'image témoin ne se charge pas et cette ancienne console reste utilisable.
"use strict";
(() => {
  const CIBLE = "https://unlag.fr/admin/";
  const sonde = new Image();
  sonde.onload = () => location.replace(CIBLE + location.hash);
  sonde.src = `${CIBLE}sonde.png?${Date.now()}`;
})();
