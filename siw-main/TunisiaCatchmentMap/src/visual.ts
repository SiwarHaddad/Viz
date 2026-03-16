import "leaflet/dist/leaflet.css";
import * as L from "leaflet";
import powerbi from "powerbi-visuals-api";

import IVisual = powerbi.extensibility.visual.IVisual;
import VisualConstructorOptions = powerbi.extensibility.visual.VisualConstructorOptions;
import VisualUpdateOptions = powerbi.extensibility.visual.VisualUpdateOptions;
import IVisualHost = powerbi.extensibility.visual.IVisualHost;
import DataView = powerbi.DataView;
import PrimitiveValue = powerbi.PrimitiveValue;
import ISelectionManager = powerbi.extensibility.ISelectionManager;
import ISelectionId = powerbi.visuals.ISelectionId;

type FormattingModel = powerbi.visuals.FormattingModel;

interface VisualSettings {
    defaultZoom: number;
    circleOpacity: number;
    poiMarkerSize: number;
    showLegend: boolean;
}

interface Agency {
    agencyId: string;
    agencyName: string;
    lat: number;
    lng: number;
    radiusKm: number;
    selectionId: ISelectionId;
}

interface POI {
    poiId: string;
    poiName: string;
    poiCategory: string;
    lat: number;
    lng: number;
    selectionId: ISelectionId;
}

interface POIWithDistance extends POI {
    distanceKm: number;
    agencyId: string;
    agencyName: string;
}

interface FocusablePoint {
    kind: "agency" | "poi";
    label: string;
    lat: number;
    lng: number;
    selectionId: ISelectionId;
    openPopup?: () => void;
}

export class Visual implements IVisual {
    private host: IVisualHost;
    private target: HTMLElement;
    private mapDiv: HTMLDivElement;
    private emptyDiv: HTMLDivElement;
    private legendDiv: HTMLDivElement;
    private map: L.Map;
    private agencyLayer: L.LayerGroup;
    private poiLayer: L.LayerGroup;

    private selectionManager: ISelectionManager;
    private localizationManager: powerbi.extensibility.ILocalizationManager;
    private tooltipService: any;

    private allowInteractions: boolean = true;
    private settings: VisualSettings = {
        defaultZoom: 6,
        circleOpacity: 0.12,
        poiMarkerSize: 7,
        showLegend: true
    };

    private isHighContrast: boolean = false;
    private foregroundColor: string = "#222222";
    private foregroundSelectedColor: string = "#000000";
    private backgroundColor: string = "#ffffff";

    private focusablePoints: FocusablePoint[] = [];
    private focusedPointIndex: number = -1;

    private boundKeydownHandler: (ev: KeyboardEvent) => void;
    private boundMapContextMenuHandler: (ev: MouseEvent) => void;
    private tileLayer!: L.TileLayer;

    constructor(options: VisualConstructorOptions) {
        this.host = options.host;
        this.target = options.element;
        this.selectionManager = this.host.createSelectionManager();
        this.localizationManager = this.host.createLocalizationManager();
        this.tooltipService = (this.host as any).tooltipService;
        this.allowInteractions = options.host.hostCapabilities?.allowInteractions ?? true;

        this.readHostColors();

        this.target.style.position = "relative";
        this.target.style.width = "100%";
        this.target.style.height = "100%";
        this.target.style.overflow = "hidden";

        this.mapDiv = document.createElement("div");
        this.mapDiv.id = "map";
        this.mapDiv.style.width = "100%";
        this.mapDiv.style.height = "100%";
        this.mapDiv.style.outline = "none";
        this.mapDiv.tabIndex = 0;
        this.mapDiv.setAttribute("role", "application");
        this.mapDiv.setAttribute("aria-label", "Tunisia catchment map");
        this.target.appendChild(this.mapDiv);

        this.emptyDiv = document.createElement("div");
        this.emptyDiv.style.position = "absolute";
        this.emptyDiv.style.inset = "0";
        this.emptyDiv.style.display = "none";
        this.emptyDiv.style.alignItems = "center";
        this.emptyDiv.style.justifyContent = "center";
        this.emptyDiv.style.textAlign = "center";
        this.emptyDiv.style.padding = "24px";
        this.emptyDiv.style.fontFamily = "Segoe UI, sans-serif";
        this.emptyDiv.style.fontSize = "14px";
        this.emptyDiv.style.lineHeight = "1.5";
        this.target.appendChild(this.emptyDiv);

        this.legendDiv = document.createElement("div");
        this.legendDiv.style.position = "absolute";
        this.legendDiv.style.top = "10px";
        this.legendDiv.style.right = "10px";
        this.legendDiv.style.background = "rgba(255, 255, 255, 0.95)";
        this.legendDiv.style.padding = "12px";
        this.legendDiv.style.borderRadius = "4px";
        this.legendDiv.style.boxShadow = "0 2px 8px rgba(0,0,0,0.15)";
        this.legendDiv.style.fontFamily = "Segoe UI, sans-serif";
        this.legendDiv.style.fontSize = "12px";
        this.legendDiv.style.maxHeight = "calc(100% - 20px)";
        this.legendDiv.style.overflowY = "auto";
        this.legendDiv.style.minWidth = "150px";
        this.legendDiv.style.zIndex = "1000";
        this.legendDiv.style.display = "none";
        this.target.appendChild(this.legendDiv);

        this.map = L.map(this.mapDiv, {
            zoomControl: true,
            attributionControl: true,
            keyboard: true
        }).setView([34.0, 9.0], this.settings.defaultZoom);

        this.tileLayer = L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
            attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
            subdomains: "abcd",
            maxZoom: 20
        });
        this.tileLayer.addTo(this.map);

        this.agencyLayer = L.layerGroup().addTo(this.map);
        this.poiLayer = L.layerGroup().addTo(this.map);

        this.boundKeydownHandler = this.handleKeydown.bind(this);
        this.mapDiv.addEventListener("keydown", this.boundKeydownHandler);

        this.boundMapContextMenuHandler = this.handleEmptySpaceContextMenu.bind(this);
        this.mapDiv.addEventListener("contextmenu", this.boundMapContextMenuHandler);

        this.map.on("click", async () => {
            if (!this.allowInteractions) {
                return;
            }
            await this.selectionManager.clear();
        });

        this.applyInteractionState();
        this.applyBackgroundStyling();
    }

    public update(options: VisualUpdateOptions): void {
        this.host.eventService.renderingStarted(options);

        try {
            this.resizeViewport(options);
            this.readHostColors();
            this.readSettings(options.dataViews?.[0]);
            this.allowInteractions = this.host.hostCapabilities?.allowInteractions ?? true;
            this.applyInteractionState();
            this.applyBackgroundStyling();

            const { agencies, pois } = this.extractData(options.dataViews?.[0]);

            console.log("Extracted agencies:", agencies.length);
            console.log("Extracted POIs:", pois.length);

            if (agencies.length === 0) {
                this.clearLayersAndState();
                this.showLandingPage();
                this.hideLegend();
                this.map.invalidateSize(true);
                this.host.eventService.renderingFinished(options);
                return;
            }

            this.hideLandingPage();
            this.clearLayersAndState();

            const poisWithDistance = this.computeDistances(agencies, pois);
            console.log("POIs with distance:", poisWithDistance.length);
            
            this.renderMap(agencies, poisWithDistance);

            setTimeout(() => {
                this.map.invalidateSize(true);
            }, 0);

            this.host.eventService.renderingFinished(options);
        } catch (error) {
            console.error("Visual update error:", error);
            this.host.eventService.renderingFailed(
                options,
                error instanceof Error ? error.message : String(error)
            );
            throw error;
        }
    }

    public getFormattingModel(): FormattingModel {
        const model = {
            cards: [
                {
                    displayName: this.getString("Card_MapSettings", "Map settings"),
                    uid: "mapSettings_card",
                    analyticsPane: false,
                    groups: [
                        {
                            displayName: this.getString("Card_MapSettings", "Map settings"),
                            uid: "mapSettings_group",
                            slices: [
                                {
                                    uid: "mapSettings_defaultZoom",
                                    displayName: this.getString("Prop_DefaultZoom", "Default zoom"),
                                    control: {
                                        type: powerbi.visuals.FormattingComponent.NumUpDown,
                                        properties: {
                                            descriptor: {
                                                objectName: "mapSettings",
                                                propertyName: "defaultZoom"
                                            },
                                            value: this.settings.defaultZoom
                                        }
                                    }
                                },
                                {
                                    uid: "mapSettings_circleOpacity",
                                    displayName: this.getString("Prop_CircleOpacity", "Circle opacity"),
                                    control: {
                                        type: powerbi.visuals.FormattingComponent.NumUpDown,
                                        properties: {
                                            descriptor: {
                                                objectName: "mapSettings",
                                                propertyName: "circleOpacity"
                                            },
                                            value: this.settings.circleOpacity
                                        }
                                    }
                                },
                                {
                                    uid: "mapSettings_poiMarkerSize",
                                    displayName: this.getString("Prop_PoiMarkerSize", "POI marker size"),
                                    control: {
                                        type: powerbi.visuals.FormattingComponent.NumUpDown,
                                        properties: {
                                            descriptor: {
                                                objectName: "mapSettings",
                                                propertyName: "poiMarkerSize"
                                            },
                                            value: this.settings.poiMarkerSize
                                        }
                                    }
                                },
                                {
                                    uid: "mapSettings_showLegend",
                                    displayName: this.getString("Prop_ShowLegend", "Show legend"),
                                    control: {
                                        type: powerbi.visuals.FormattingComponent.ToggleSwitch,
                                        properties: {
                                            descriptor: {
                                                objectName: "mapSettings",
                                                propertyName: "showLegend"
                                            },
                                            value: this.settings.showLegend
                                        }
                                    }
                                }
                            ]
                        }
                    ]
                }
            ]
        };

        return model as unknown as FormattingModel;
    }

    public destroy(): void {
        this.mapDiv.removeEventListener("keydown", this.boundKeydownHandler);
        this.mapDiv.removeEventListener("contextmenu", this.boundMapContextMenuHandler);
        this.map.remove();
    }

    private resizeViewport(options: VisualUpdateOptions): void {
        const width = Math.max(0, options.viewport.width);
        const height = Math.max(0, options.viewport.height);

        this.mapDiv.style.width = `${width}px`;
        this.mapDiv.style.height = `${height}px`;
        this.emptyDiv.style.width = `${width}px`;
        this.emptyDiv.style.height = `${height}px`;

        this.map.invalidateSize(false);
    }

    private readHostColors(): void {
        const palette = this.host.colorPalette as any;
        this.isHighContrast = !!palette?.isHighContrast;
        this.foregroundColor = palette?.foreground?.value ?? "#222222";
        this.foregroundSelectedColor = palette?.foregroundSelected?.value ?? this.foregroundColor;
        this.backgroundColor = palette?.background?.value ?? "#ffffff";
    }

    private applyBackgroundStyling(): void {
        this.mapDiv.style.background = this.backgroundColor;
        this.emptyDiv.style.background = this.backgroundColor;
        this.emptyDiv.style.color = this.foregroundColor;
        
        if (this.isHighContrast) {
            this.legendDiv.style.background = this.backgroundColor;
            this.legendDiv.style.color = this.foregroundColor;
            this.legendDiv.style.border = `1px solid ${this.foregroundColor}`;
        } else {
            this.legendDiv.style.background = "rgba(255, 255, 255, 0.95)";
            this.legendDiv.style.color = "#222222";
            this.legendDiv.style.border = "none";
        }
    }

    private readSettings(dataView?: DataView): void {
        const objects = dataView?.metadata?.objects;

        this.settings.defaultZoom = this.readNumericObject(
            objects,
            "mapSettings",
            "defaultZoom",
            6,
            1,
            18
        );

        this.settings.circleOpacity = this.readNumericObject(
            objects,
            "mapSettings",
            "circleOpacity",
            0.12,
            0,
            1
        );

        this.settings.poiMarkerSize = this.readNumericObject(
            objects,
            "mapSettings",
            "poiMarkerSize",
            7,
            2,
            20
        );

        this.settings.showLegend = this.readBooleanObject(
            objects,
            "mapSettings",
            "showLegend",
            true
        );
    }

    private readNumericObject(
        objects: powerbi.DataViewObjects | undefined,
        objectName: string,
        propertyName: string,
        defaultValue: number,
        minValue: number,
        maxValue: number
    ): number {
        const raw = (objects as any)?.[objectName]?.[propertyName];
        const value = Number(raw);

        if (Number.isNaN(value)) {
            return defaultValue;
        }

        return Math.max(minValue, Math.min(maxValue, value));
    }

    private readBooleanObject(
        objects: powerbi.DataViewObjects | undefined,
        objectName: string,
        propertyName: string,
        defaultValue: boolean
    ): boolean {
        const raw = (objects as any)?.[objectName]?.[propertyName];
        
        if (raw === undefined || raw === null) {
            return defaultValue;
        }

        return Boolean(raw);
    }

    private extractData(dataView?: DataView): { agencies: Agency[], pois: POI[] } {
        const agencies: Agency[] = [];
        const pois: POI[] = [];

        const table = dataView?.table;
        if (!table || !table.rows || !table.columns) {
            return { agencies, pois };
        }

        const roleIndex: Record<string, number> = {};

        table.columns.forEach((col, idx) => {
            const roles = col.roles || {};
            Object.keys(roles).forEach((roleName) => {
                if ((roles as any)[roleName]) {
                    roleIndex[roleName] = idx;
                }
            });
        });

        const agenciesMap = new Map<string, Agency>();
        const poisMap = new Map<string, POI>();

        for (let i = 0; i < table.rows.length; i++) {
            const row = table.rows[i];

            if (roleIndex["agencyId"] !== undefined) {
                const agencyId = String(row[roleIndex["agencyId"]] ?? "");
                const agencyName = roleIndex["agencyName"] !== undefined 
                    ? String(row[roleIndex["agencyName"]] ?? "") 
                    : agencyId;
                const agencyLat = roleIndex["agencyLat"] !== undefined 
                    ? Number(row[roleIndex["agencyLat"]]) 
                    : NaN;
                const agencyLng = roleIndex["agencyLng"] !== undefined 
                    ? Number(row[roleIndex["agencyLng"]]) 
                    : NaN;
                const radiusKm = roleIndex["radiusKm"] !== undefined 
                    ? Number(row[roleIndex["radiusKm"]]) 
                    : NaN;

                if (!Number.isNaN(agencyLat) && !Number.isNaN(agencyLng) && !Number.isNaN(radiusKm) && !agenciesMap.has(agencyId)) {
                    const selectionId = this.host
                        .createSelectionIdBuilder()
                        .withTable(table, i)
                        .createSelectionId();

                    agenciesMap.set(agencyId, {
                        agencyId,
                        agencyName,
                        lat: agencyLat,
                        lng: agencyLng,
                        radiusKm,
                        selectionId
                    });
                }
            }

            if (roleIndex["poiId"] !== undefined) {
                const poiId = String(row[roleIndex["poiId"]] ?? "");
                const poiName = roleIndex["poiName"] !== undefined 
                    ? String(row[roleIndex["poiName"]] ?? "") 
                    : poiId;
                const poiCategory = roleIndex["poiCategory"] !== undefined 
                    ? String(row[roleIndex["poiCategory"]] ?? "") 
                    : "";
                const poiLat = roleIndex["poiLat"] !== undefined 
                    ? Number(row[roleIndex["poiLat"]]) 
                    : NaN;
                const poiLng = roleIndex["poiLng"] !== undefined 
                    ? Number(row[roleIndex["poiLng"]]) 
                    : NaN;

                if (!Number.isNaN(poiLat) && !Number.isNaN(poiLng) && !poisMap.has(poiId)) {
                    const selectionId = this.host
                        .createSelectionIdBuilder()
                        .withTable(table, i)
                        .createSelectionId();

                    poisMap.set(poiId, {
                        poiId,
                        poiName,
                        poiCategory,
                        lat: poiLat,
                        lng: poiLng,
                        selectionId
                    });
                }
            }
        }

        return {
            agencies: Array.from(agenciesMap.values()),
            pois: Array.from(poisMap.values())
        };
    }

    private calculateDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
        const R = 6371;
        const dLat = this.toRadians(lat2 - lat1);
        const dLng = this.toRadians(lng2 - lng1);
        
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                  Math.cos(this.toRadians(lat1)) * Math.cos(this.toRadians(lat2)) *
                  Math.sin(dLng / 2) * Math.sin(dLng / 2);
        
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    }

    private toRadians(degrees: number): number {
        return degrees * (Math.PI / 180);
    }

    private computeDistances(agencies: Agency[], pois: POI[]): POIWithDistance[] {
        const result: POIWithDistance[] = [];
        const seenPOIs = new Set<string>();

        for (const agency of agencies) {
            for (const poi of pois) {
                const distance = this.calculateDistance(
                    agency.lat,
                    agency.lng,
                    poi.lat,
                    poi.lng
                );

                if (distance <= agency.radiusKm) {
                    const key = `${agency.agencyId}_${poi.poiId}`;
                    
                    if (!seenPOIs.has(key)) {
                        seenPOIs.add(key);
                        
                        result.push({
                            ...poi,
                            distanceKm: distance,
                            agencyId: agency.agencyId,
                            agencyName: agency.agencyName
                        });
                    }
                }
            }
        }

        return result;
    }

    private clearLayersAndState(): void {
        if (this.agencyLayer) {
            this.agencyLayer.clearLayers();
        }

        if (this.poiLayer) {
            this.poiLayer.clearLayers();
        }

        this.focusablePoints = [];
        this.focusedPointIndex = -1;
        this.hideTooltip();
    }

    private renderMap(agencies: Agency[], poisWithDistance: POIWithDistance[]): void {
        const categoryColors = new Map<string, string>();

        poisWithDistance.forEach((poi) => {
            if (poi.poiCategory && !categoryColors.has(poi.poiCategory)) {
                const color = this.isHighContrast
                    ? this.foregroundColor
                    : this.getSeriesColor(poi.poiCategory);
                categoryColors.set(poi.poiCategory, color);
            }
        });

        agencies.forEach((agency) => {
            const circleColor = this.isHighContrast
                ? this.foregroundColor
                : this.getSeriesColor(`agency-${agency.agencyId}`);

            const circle = L.circle([agency.lat, agency.lng], {
                radius: agency.radiusKm * 1000,
                color: circleColor,
                fillColor: circleColor,
                fillOpacity: this.isHighContrast ? 0 : this.settings.circleOpacity,
                opacity: 1,
                weight: 2
            });

            circle.bindPopup(this.getAgencyPopupHtml(agency));
            circle.addTo(this.agencyLayer);
            if ((circle as any).bringToBack) {
                (circle as any).bringToBack();
            }
        });

        poisWithDistance.forEach((poi) => {
            const poiColor = this.isHighContrast
                ? this.foregroundColor
                : this.getSeriesColor(poi.poiCategory || "poi");

            const poiMarker = L.circleMarker([poi.lat, poi.lng], {
                radius: this.settings.poiMarkerSize,
                color: poiColor,
                fillColor: poiColor,
                fillOpacity: 0.95,
                opacity: 0.95,
                weight: 2
            });

            poiMarker.bindPopup(this.getPoiPopupHtml(poi));

            poiMarker.on("click", async (e: L.LeafletMouseEvent) => {
                if (!this.allowInteractions) {
                    return;
                }

                const multi = this.isMultiSelectEvent(e.originalEvent);
                await this.selectionManager.select(poi.selectionId, multi);
                poiMarker.setStyle({
                    weight: 3,
                    color: this.isHighContrast ? this.foregroundSelectedColor : poiColor
                });
            });

            poiMarker.on("contextmenu", (e: L.LeafletMouseEvent) => {
                e.originalEvent.preventDefault();
                this.selectionManager.showContextMenu(poi.selectionId, {
                    x: (e.originalEvent as MouseEvent).clientX,
                    y: (e.originalEvent as MouseEvent).clientY
                });
            });

            poiMarker.on("mouseover", (e: L.LeafletMouseEvent) => {
                this.showTooltipForPoi(poi, e.originalEvent as MouseEvent);
            });

            poiMarker.on("mousemove", (e: L.LeafletMouseEvent) => {
                this.moveTooltip(e.originalEvent as MouseEvent);
            });

            poiMarker.on("mouseout", () => {
                this.hideTooltip();
            });

            poiMarker.addTo(this.poiLayer);
            if ((poiMarker as any).bringToFront) {
                (poiMarker as any).bringToFront();
            }

            this.focusablePoints.push({
                kind: "poi",
                label: poi.poiName || poi.poiId || "POI",
                lat: poi.lat,
                lng: poi.lng,
                selectionId: poi.selectionId,
                openPopup: () => poiMarker.openPopup()
            });
        });

        agencies.forEach((agency) => {
            const agencyColor = this.isHighContrast
                ? this.foregroundColor
                : "#1f4e79";

            const agencyMarker = L.marker([agency.lat, agency.lng], {
                icon: this.createAgencyDivIcon(agencyColor),
                opacity: 1
            });

            agencyMarker.bindPopup(this.getAgencyPopupHtml(agency));

            agencyMarker.on("click", async (e: L.LeafletMouseEvent) => {
                if (!this.allowInteractions) {
                    return;
                }

                const multi = this.isMultiSelectEvent(e.originalEvent);
                await this.selectionManager.select(agency.selectionId, multi);
            });

            agencyMarker.on("contextmenu", (e: L.LeafletMouseEvent) => {
                e.originalEvent.preventDefault();
                this.selectionManager.showContextMenu(agency.selectionId, {
                    x: (e.originalEvent as MouseEvent).clientX,
                    y: (e.originalEvent as MouseEvent).clientY
                });
            });

            agencyMarker.on("mouseover", (e: L.LeafletMouseEvent) => {
                this.showSimpleTooltip(
                    this.getString("Tooltip_Agency", "Agency"),
                    agency.agencyName,
                    e.originalEvent as MouseEvent
                );
            });

            agencyMarker.on("mousemove", (e: L.LeafletMouseEvent) => {
                this.moveTooltip(e.originalEvent as MouseEvent);
            });

            agencyMarker.on("mouseout", () => {
                this.hideTooltip();
            });

            agencyMarker.addTo(this.agencyLayer);

            this.focusablePoints.push({
                kind: "agency",
                label: agency.agencyName || agency.agencyId || "Agency",
                lat: agency.lat,
                lng: agency.lng,
                selectionId: agency.selectionId,
                openPopup: () => agencyMarker.openPopup()
            });
        });

        if (this.settings.showLegend && categoryColors.size > 0) {
            this.renderLegend(categoryColors);
        } else {
            this.hideLegend();
        }

        const group = L.featureGroup([
            this.agencyLayer,
            this.poiLayer
        ]);

        const bounds = group.getBounds();
        if (bounds.isValid()) {
            this.map.fitBounds(bounds.pad(0.1));
        } else {
            this.map.setView([34.0, 9.0], this.settings.defaultZoom);
        }

        this.map.invalidateSize(false);
    }

    private renderLegend(categoryColors: Map<string, string>): void {
        while (this.legendDiv.firstChild) {
            this.legendDiv.removeChild(this.legendDiv.firstChild);
        }

        const title = document.createElement("div");
        title.style.fontWeight = "600";
        title.style.marginBottom = "8px";
        title.style.paddingBottom = "8px";
        title.style.borderBottom = this.isHighContrast 
            ? `1px solid ${this.foregroundColor}`
            : "1px solid #e0e0e0";
        title.textContent = this.getString("Legend_POICategories", "POI Categories");
        this.legendDiv.appendChild(title);

        const sortedCategories = Array.from(categoryColors.entries()).sort((a, b) => 
            a[0].localeCompare(b[0])
        );

        sortedCategories.forEach(([category, color]) => {
            const item = document.createElement("div");
            item.style.display = "flex";
            item.style.alignItems = "center";
            item.style.marginTop = "6px";
            item.style.gap = "8px";

            const marker = document.createElement("div");
            marker.style.width = `${this.settings.poiMarkerSize * 2}px`;
            marker.style.height = `${this.settings.poiMarkerSize * 2}px`;
            marker.style.borderRadius = "50%";
            marker.style.backgroundColor = color;
            marker.style.border = `2px solid ${color}`;
            marker.style.flexShrink = "0";

            const label = document.createElement("span");
            label.textContent = category || "(No category)";
            label.style.fontSize = "11px";
            label.style.lineHeight = "1.2";

            item.appendChild(marker);
            item.appendChild(label);
            this.legendDiv.appendChild(item);
        });

        this.legendDiv.style.display = "block";
    }

    private hideLegend(): void {
        this.legendDiv.style.display = "none";
    }

    private createAgencyDivIcon(color: string): L.DivIcon {
        const borderColor = this.isHighContrast ? this.foregroundColor : "#ffffff";

        return L.divIcon({
            className: "agency-div-icon",
            iconSize: [20, 20],
            iconAnchor: [10, 10],
            popupAnchor: [0, -10],
            html:
                `<div style="
                    width: 14px;
                    height: 14px;
                    background: ${color};
                    border: 2px solid ${borderColor};
                    transform: rotate(45deg);
                    box-shadow: 0 0 2px rgba(0,0,0,0.35);
                    margin: 1px auto;
                "></div>`
        });
    }

    private showLandingPage(): void {
        this.emptyDiv.style.display = "flex";
        this.mapDiv.style.visibility = "hidden";

        const title = this.getString("Landing_Title", "Tunisia catchment map");
        const body = this.getString(
            "Landing_Body",
            "Bind the agency and POI fields, then select one or more agencies to display catchment areas."
        );

        while (this.emptyDiv.firstChild) {
            this.emptyDiv.removeChild(this.emptyDiv.firstChild);
        }

        const container = document.createElement("div");
        container.style.maxWidth = "420px";

        const titleDiv = document.createElement("div");
        titleDiv.style.fontSize = "18px";
        titleDiv.style.fontWeight = "600";
        titleDiv.style.marginBottom = "8px";
        titleDiv.textContent = title;

        const bodyDiv = document.createElement("div");
        bodyDiv.textContent = body;

        container.appendChild(titleDiv);
        container.appendChild(bodyDiv);
        this.emptyDiv.appendChild(container);
    }

    private hideLandingPage(): void {
        this.emptyDiv.style.display = "none";
        this.mapDiv.style.visibility = "visible";
    }

    private applyInteractionState(): void {
        if (this.allowInteractions) {
            this.map.dragging.enable();
            this.map.scrollWheelZoom.enable();
            this.map.doubleClickZoom.enable();
            this.map.boxZoom.enable();
            this.map.keyboard.enable();
            if ((this.map as any).touchZoom) {
                (this.map as any).touchZoom.enable();
            }
        } else {
            this.map.dragging.disable();
            this.map.scrollWheelZoom.disable();
            this.map.doubleClickZoom.disable();
            this.map.boxZoom.disable();
            this.map.keyboard.disable();
            if ((this.map as any).touchZoom) {
                (this.map as any).touchZoom.disable();
            }
        }
    }

    private handleEmptySpaceContextMenu(ev: MouseEvent): void {
        ev.preventDefault();

        this.selectionManager.showContextMenu({}, {
            x: ev.clientX,
            y: ev.clientY
        });
    }

    private handleKeydown(ev: KeyboardEvent): void {
        if (this.focusablePoints.length === 0) {
            return;
        }

        if (ev.key === "Enter") {
            ev.preventDefault();

            if (this.focusedPointIndex < 0) {
                this.focusedPointIndex = 0;
                this.focusCurrentPoint();
                return;
            }

            if (!this.allowInteractions) {
                return;
            }

            const point = this.focusablePoints[this.focusedPointIndex];
            void this.selectionManager.select(point.selectionId, ev.ctrlKey || ev.metaKey);
            point.openPopup?.();
            return;
        }

        if (ev.key === "Escape") {
            this.focusedPointIndex = -1;
            this.hideTooltip();
            return;
        }

        if (ev.key === "ArrowRight" || ev.key === "ArrowDown" || ev.key === "Tab") {
            ev.preventDefault();
            this.focusedPointIndex =
                this.focusedPointIndex < 0
                    ? 0
                    : (this.focusedPointIndex + 1) % this.focusablePoints.length;
            this.focusCurrentPoint();
            return;
        }

        if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
            ev.preventDefault();
            this.focusedPointIndex =
                this.focusedPointIndex < 0
                    ? this.focusablePoints.length - 1
                    : (this.focusedPointIndex - 1 + this.focusablePoints.length) % this.focusablePoints.length;
            this.focusCurrentPoint();
        }
    }

    private focusCurrentPoint(): void {
        if (this.focusedPointIndex < 0 || this.focusedPointIndex >= this.focusablePoints.length) {
            return;
        }

        const point = this.focusablePoints[this.focusedPointIndex];
        this.map.panTo([point.lat, point.lng], { animate: false });
        point.openPopup?.();

        this.showSimpleTooltip(
            point.kind === "agency"
                ? this.getString("Tooltip_Agency", "Agency")
                : this.getString("Tooltip_POI", "POI"),
            point.label
        );
    }

    private showTooltipForPoi(poi: POIWithDistance, mouseEvent?: MouseEvent): void {
        if (!this.tooltipService?.show) {
            return;
        }

        this.tooltipService.show({
            coordinates: [mouseEvent?.clientX ?? 0, mouseEvent?.clientY ?? 0],
            isTouchEvent: false,
            dataItems: [
                { displayName: this.getString("Tooltip_POI", "POI"), value: poi.poiName || poi.poiId || "" },
                { displayName: this.getString("Tooltip_Category", "Category"), value: poi.poiCategory || "" },
                { displayName: this.getString("Tooltip_Agency", "Agency"), value: poi.agencyName || "" },
                { displayName: this.getString("Tooltip_DistanceKm", "Distance (km)"), value: poi.distanceKm.toFixed(2) }
            ],
            identities: [poi.selectionId]
        });
    }

    private showSimpleTooltip(title: string, value: string, mouseEvent?: MouseEvent): void {
        if (!this.tooltipService?.show) {
            return;
        }

        this.tooltipService.show({
            coordinates: [mouseEvent?.clientX ?? 0, mouseEvent?.clientY ?? 0],
            isTouchEvent: false,
            dataItems: [{ displayName: title, value }]
        });
    }

    private moveTooltip(mouseEvent: MouseEvent): void {
        if (!this.tooltipService?.move) {
            return;
        }

        this.tooltipService.move({
            coordinates: [mouseEvent.clientX, mouseEvent.clientY],
            isTouchEvent: false
        });
    }

    private hideTooltip(): void {
        if (!this.tooltipService?.hide) {
            return;
        }

        this.tooltipService.hide({
            immediately: true,
            isTouchEvent: false
        });
    }

    private getPoiPopupHtml(poi: POIWithDistance): string {
        return `
            <div>
                <div><b>${this.escapeHtml(poi.poiName || poi.poiId)}</b></div>
                <div>Category: ${this.escapeHtml(poi.poiCategory)}</div>
                <div>Agency: ${this.escapeHtml(poi.agencyName)}</div>
                <div>Distance: ${poi.distanceKm.toFixed(2)} km</div>
            </div>
        `;
    }

    private getAgencyPopupHtml(agency: Agency): string {
        return `
            <div>
                <div><b>${this.escapeHtml(agency.agencyName || agency.agencyId)}</b></div>
                <div>Radius: ${agency.radiusKm.toFixed(2)} km</div>
            </div>
        `;
    }

    private getSeriesColor(key: string): string {
        const color = this.host.colorPalette.getColor(key);
        return color?.value ?? "#1f77b4";
    }

    private isMultiSelectEvent(event: Event): boolean {
        const mouseEvent = event as MouseEvent;
        return !!mouseEvent && (mouseEvent.ctrlKey || mouseEvent.metaKey);
    }

    private getString(key: string, fallback: string): string {
        try {
            const localized = this.localizationManager.getDisplayName(key);
            return localized || fallback;
        } catch {
            return fallback;
        }
    }

    private escapeHtml(value: string): string {
        return value
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }
}