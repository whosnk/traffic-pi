[out:json][timeout:35][bbox:32.178,120.765,32.255,120.873];
(
  way["highway"~"^(trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service)$"];
  way["waterway"~"^(river|canal|stream|drain)$"];
  way["natural"="water"];
  way["landuse"~"^(reservoir|basin|residential|forest|meadow|village_green|recreation_ground)$"];
  way["leisure"~"^(park|garden|nature_reserve)$"];
  node["place"~"^(town|village|hamlet|suburb|quarter|neighbourhood|locality)$"]["name"];
);
out geom;
