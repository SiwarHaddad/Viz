# Tunisia Catchment Map

This repository contains the source code for a private Power&nbsp;BI custom visual that displays catchment areas for Tunisian bank agencies.  The visual uses **D3.js** to draw circular coverage zones around each selected agency and plots nearby points of interest (POIs) filtered by category and distance.  All data binding, filtering and cross–highlighting are handled by Power BI; the visual simply renders the filtered dataset it receives.

## Files

| File/Folder            | Purpose                                                      |
|----------------------- | -------------------------------------------------------------|
| `package.json`         | NPM dependencies and build scripts.                          |
| `pbiviz.json`          | Metadata for the Power BI visual (name, version, dependencies). |
| `capabilities.json`    | Defines the data roles used by the visual.                   |
| `tsconfig.json`        | TypeScript compiler configuration.                            |
| `src/visual.ts`        | TypeScript implementation of the visual using D3.js.          |
| `style/visual.less`    | Simple stylesheet for the SVG container.                      |
| `README.md`            | This file.                                                   |

## Prerequisites

To build and run this visual locally you will need:

* **Node.js** (version 14 or later is recommended) and **npm**.
* **Power BI Visuals Tools**.  Install globally with:

  ```bash
  npm install -g powerbi-visuals-tools
  ```

* A development version of **Power BI Desktop** if you want to test the visual locally.  For final deployment you can import the packaged `.pbiviz` file into any report.

## Building the visual

1. Install dependencies:

   ```bash
   npm install
   ```

2. (Optional) Start a development server that automatically recompiles on change and opens a sandbox report:

   ```bash
   pbiviz start
   ```

   This will launch a browser window where you can add sample data and test the visual live.  Use the **Fields** pane to bind each data role defined in `capabilities.json`.

3. When you are ready to create a distributable file, run:

   ```bash
   pbiviz package
   ```

   The output file will be placed under the `dist/` directory (e.g. `TunisiaCatchmentMap.pbiviz`).  This file can be imported into Power BI Desktop via **Import from file** in the visualizations pane.

## Using the visual in a report

1. **Import the `.pbiviz` file** into Power BI Desktop:
   * Open Power BI Desktop.
   * In the **Visualizations** pane, click the ellipsis (⋯) and choose **Import from file**.
   * Select the `.pbiviz` file produced during packaging.

2. **Prepare your model**.  Create a view in your PostgreSQL database combining agencies and POIs as shown below (adjust table names as needed):

   ```sql
   CREATE OR REPLACE VIEW v_zone_chalandise_map AS
   SELECT
       b.id AS agence_id,
       b.name AS agence,
       b.city AS agence_city,
       b.governorate AS agence_governorate,
       ST_Y(b.geom) AS agence_latitude,
       ST_X(b.geom) AS agence_longitude,
       p.id AS poi_id,
       p.name AS poi_name,
       p.city AS poi_city,
       p.governorate AS poi_governorate,
       c.code AS poi_category,
       COALESCE(p.color, '#d62728') AS poi_color,
       ST_Y(p.geom) AS poi_latitude,
       ST_X(p.geom) AS poi_longitude,
       ST_DistanceSphere(b.geom, p.geom) / 1000.0 AS distance_km
   FROM poi b
   JOIN poi_category cb ON cb.id = b.category_id
   JOIN poi p ON p.id <> b.id
   JOIN poi_category c ON c.id = p.category_id
   WHERE cb.code = 'banque';
   ```

   Load this view into Power BI along with your `v_banques` table and any slicer tables (e.g. a `RadiusTable`).  Create relationships between `v_banques` and `v_zone_chalandise_map` using the agency ID.

3. **Create DAX measures** for the radius slicer and POI filtering:

   ```DAX
   SelectedRadiusKm = SELECTEDVALUE(RadiusTable[RadiusKm], 5)

   POIVisible =
   VAR R = [SelectedRadiusKm]
   RETURN
   IF ( MAX(v_zone_chalandise_map[distance_km]) <= R, 1, 0 )
   ```

4. **Add the visual** to your report and bind fields:
   * Drag the **Tunisia Catchment Map** from the visualizations pane onto the report canvas.
   * In the **Fields** pane, bind the following columns/measure to the matching data roles:

     | Data role      | Field from model                     |
     |---------------|--------------------------------------|
     | Agency        | `v_zone_chalandise_map[agence]`      |
     | Agency ID     | `v_zone_chalandise_map[agence_id]`   |
     | Agency Latitude | `v_zone_chalandise_map[agence_latitude]` |
     | Agency Longitude | `v_zone_chalandise_map[agence_longitude]` |
     | POI ID         | `v_zone_chalandise_map[poi_id]`      |
     | POI Name       | `v_zone_chalandise_map[poi_name]`    |
     | POI Category   | `v_zone_chalandise_map[poi_category]` |
     | POI Color      | `v_zone_chalandise_map[poi_color]`    |
     | POI Latitude   | `v_zone_chalandise_map[poi_latitude]` |
     | POI Longitude  | `v_zone_chalandise_map[poi_longitude]` |
     | Distance Km    | `v_zone_chalandise_map[distance_km]`  |
     | Radius Km      | `[SelectedRadiusKm]` measure         |

   * Apply a **visual-level filter** on the `POIVisible` measure to only include rows where the value equals 1.  This ensures that only POIs inside the selected radius are plotted.

5. **Use slicers** to control the map:
   * Use a table visual listing bank agencies from `v_banques`; selecting one or more agencies cross–filters the map.
   * Use a slicer bound to `RadiusTable[RadiusKm]` to change the coverage radius.  The circles on the map will expand or contract accordingly.
   * Use a slicer bound to `v_zone_chalandise_map[poi_category]` to filter which types of POIs are displayed.

That’s it!  The map will update automatically in response to your slicers and selections.  You can further customise styles and behaviours by editing the TypeScript and LESS files provided in this project.