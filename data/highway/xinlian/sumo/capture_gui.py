"""Capture the final network using native, zero-vehicle SUMO GUI snapshots."""

from pathlib import Path
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

from build_network import SITE, SUMO, run


def main():
    output = SITE / "audit"
    network = ET.parse(SUMO / "xinlian.net.xml").getroot()
    x0, y0, x1, y1 = map(float, network.find("location").attrib["convBoundary"].split(","))
    center = network.find("junction[@id='12395312110']").attrib
    views = (
        ("xinlian-sumo-gui.png", 85, (x0 + x1) / 2, (y0 + y1) / 2),
        ("xinlian-sumo-gui-detail.png", 330, float(center["x"]), float(center["y"])),
    )
    with TemporaryDirectory(prefix="traffic-pi-xinlian-gui-") as directory:
        temporary = Path(directory)
        for name, zoom, x, y in views:
            settings = ET.Element("viewsettings")
            ET.SubElement(settings, "scheme", name="standard")
            ET.SubElement(settings, "viewport", zoom=str(zoom), x=str(x), y=str(y), angle="0")
            snapshot = temporary / name
            ET.SubElement(settings, "snapshot", file=str(snapshot), time="1")
            config = temporary / "view.xml"
            ET.ElementTree(settings).write(config, encoding="utf-8", xml_declaration=True)
            run(["sumo-gui", "-c", str(SUMO / "xinlian.sumocfg"),
                 "--gui-settings-file", str(config), "--window-size", "1400,1050",
                 "--end", "2", "--delay", "150", "--start", "--quit-on-end"], SUMO)
            image = snapshot.read_bytes()
            if not image.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError(f"SUMO GUI did not produce a PNG for {name}")
            (output / name).write_bytes(image)


if __name__ == "__main__":
    main()
