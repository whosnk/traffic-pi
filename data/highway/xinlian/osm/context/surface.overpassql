[out:json][timeout:30][bbox:32.178,120.765,32.255,120.873];
(
  way["landuse"~"^(farmland|farmyard|orchard|allotments|grass|forest|meadow|residential|retail|commercial|industrial|village_green|plant_nursery)$"];
  way["natural"~"^(wood|grassland|scrub|wetland)$"];
  way["building"];
);
out geom;
