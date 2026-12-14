[out:json][timeout:30][bbox:32.153,120.726,32.279,120.916];
(
way["highway"~"^(trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service)$"];
way["waterway"~"^(river|canal|stream|drain|ditch)$"];
way["railway"="rail"];
way["natural"~"^(water|wood|scrub|grassland|wetland)$"];
way["landuse"~"^(reservoir|basin|residential|forest|meadow|grass|village_green|recreation_ground|farmland|orchard)$"];
way["leisure"~"^(park|garden|nature_reserve|pitch)$"];
way["building"];
node["place"~"^(town|village|hamlet|suburb|quarter|neighbourhood|locality)$"]["name"];
relation["type"="multipolygon"]["natural"~"^(water|wood|scrub|grassland|wetland)$"];
relation["type"="multipolygon"]["landuse"~"^(residential|forest|meadow|grass|village_green|farmland|orchard|basin|reservoir)$"];
);
out geom;
