//! H3 hierarchical geospatial indexing for country-level aggregates.

use crate::centroid;
use crate::model::{Flow, GeoDensity};
use h3o::{CellIndex, LatLng, Resolution};
use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum GeoError {
    #[error("invalid latitude/longitude for H3: {0}")]
    InvalidLatLng(String),
}

/// H3 cells containing a point at resolutions 2, 3 and 4.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct H3Cells {
    pub r2: String,
    pub r3: String,
    pub r4: String,
}

impl H3Cells {
    pub fn from_lat_lon(lat: f64, lon: f64) -> Result<Self, GeoError> {
        let latlng = LatLng::new(lat, lon).map_err(|error| GeoError::InvalidLatLng(error.to_string()))?;
        Ok(Self {
            r2: latlng.to_cell(Resolution::Two).to_string(),
            r3: latlng.to_cell(Resolution::Three).to_string(),
            r4: latlng.to_cell(Resolution::Four).to_string(),
        })
    }

    /// Parse the three stored cells, returning `(r2, r3, r4)` indexes.
    pub fn parse(&self) -> Result<(CellIndex, CellIndex, CellIndex), GeoError> {
        let parse = |value: &str| {
            value
                .parse::<CellIndex>()
                .map_err(|error| GeoError::InvalidLatLng(error.to_string()))
        };
        Ok((parse(&self.r2)?, parse(&self.r3)?, parse(&self.r4)?))
    }
}

/// Build a `GeoDensity` row for a country-level aggregate. Returns `None` and
/// logs a warning when the country has no Natural Earth label point or the
/// coordinates cannot be indexed; no coordinates are invented.
pub fn build_geo_density(
    layer: &str,
    direction: &str,
    cc: &str,
    name: &str,
    value: f64,
    unit: &str,
) -> Option<GeoDensity> {
    let cc = cc.trim().to_ascii_uppercase();
    if cc.len() != 2 || !value.is_finite() {
        return None;
    }
    let Some(country) = centroid::lookup(&cc) else {
        tracing::warn!(country = %cc, layer, direction, "no Natural Earth label point; skipping geo row");
        return None;
    };
    let cells = match H3Cells::from_lat_lon(country.lat, country.lon) {
        Ok(cells) => cells,
        Err(error) => {
            tracing::warn!(country = %cc, %error, "H3 indexing failed; skipping geo row");
            return None;
        }
    };
    Some(GeoDensity {
        cc: cc.clone(),
        name: if name.trim().is_empty() {
            country.name.clone()
        } else {
            name.trim().to_string()
        },
        layer: layer.to_string(),
        direction: direction.to_string(),
        value,
        unit: unit.to_string(),
        lat: country.lat,
        lon: country.lon,
        h3_r2: cells.r2,
        h3_r3: cells.r3,
        h3_r4: cells.r4,
    })
}

/// Look up representative coordinates for a country code.
pub fn country_coordinates(cc: &str) -> Option<(f64, f64)> {
    centroid::lookup(cc).map(|country| (country.lat, country.lon))
}

/// Build a flow arc with country label-point coordinates at both ends.
/// Returns `None` when either country lacks coordinates; rows are skipped
/// rather than plotted at invented positions.
#[allow(clippy::too_many_arguments)]
pub fn build_flow(
    layer: &str,
    origin_cc: &str,
    origin_name: &str,
    target_cc: &str,
    target_name: &str,
    value: f64,
    unit: &str,
) -> Option<Flow> {
    let origin_cc = origin_cc.trim().to_ascii_uppercase();
    let target_cc = target_cc.trim().to_ascii_uppercase();
    if origin_cc.len() != 2 || target_cc.len() != 2 || !value.is_finite() {
        return None;
    }
    let Some(origin) = centroid::lookup(&origin_cc) else {
        tracing::warn!(country = %origin_cc, "no Natural Earth label point for flow origin; skipping");
        return None;
    };
    let Some(target) = centroid::lookup(&target_cc) else {
        tracing::warn!(country = %target_cc, "no Natural Earth label point for flow target; skipping");
        return None;
    };
    Some(Flow {
        layer: layer.to_string(),
        origin_cc,
        origin_name: if origin_name.trim().is_empty() {
            origin.name.clone()
        } else {
            origin_name.trim().to_string()
        },
        target_cc,
        target_name: if target_name.trim().is_empty() {
            target.name.clone()
        } else {
            target_name.trim().to_string()
        },
        value,
        unit: unit.to_string(),
        origin_lat: origin.lat,
        origin_lon: origin.lon,
        target_lat: target.lat,
        target_lon: target.lon,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn h3_cells_are_valid_and_hierarchical() {
        let cells = H3Cells::from_lat_lon(39.5385, -97.4826).expect("US label point indexes");
        let (r2, r3, r4) = cells.parse().expect("valid H3 strings");
        assert_eq!(r2.resolution(), Resolution::Two);
        assert_eq!(r3.resolution(), Resolution::Three);
        assert_eq!(r4.resolution(), Resolution::Four);

        // H3 hierarchy: each finer cell's parent at the coarser resolution is
        // exactly the coarser cell computed independently from the same point.
        assert_eq!(r3.parent(Resolution::Two), Some(r2));
        assert_eq!(r4.parent(Resolution::Three), Some(r3));
        assert_eq!(r4.parent(Resolution::Two), Some(r2));
        assert_eq!(r3.children_count(Resolution::Four), 7);
        assert!(r3.children(Resolution::Four).any(|child| child == r4));
    }

    #[test]
    fn geo_density_uses_label_point_and_skips_unknown_country() {
        let row = build_geo_density("L7", "origin", "us", "United States", 12.5, "%")
            .expect("US has coordinates");
        assert_eq!(row.cc, "US");
        assert_eq!(row.layer, "L7");
        assert_eq!(row.direction, "origin");
        assert!((row.lat - 39.5385).abs() < 1e-9);
        let direct = H3Cells::from_lat_lon(row.lat, row.lon).expect("index");
        assert_eq!(row.h3_r2, direct.r2);
        assert_eq!(row.h3_r3, direct.r3);
        assert_eq!(row.h3_r4, direct.r4);
        assert!(build_geo_density("L7", "origin", "ZZ", "Nowhere", 1.0, "%").is_none());
        assert!(build_geo_density("L7", "origin", "US", "United States", f64::NAN, "%").is_none());
    }

    #[test]
    fn flow_is_enriched_with_both_endpoints() {
        let flow = build_flow("L7", "US", "United States", "FR", "France", 4.5, "%")
            .expect("both countries exist");
        assert_eq!(flow.origin_cc, "US");
        assert_eq!(flow.target_cc, "FR");
        assert!(flow.origin_lat > 0.0);
        assert!(flow.target_lat > 0.0);
        assert!(build_flow("L7", "US", "", "ZZ", "", 1.0, "%").is_none());
    }

    #[test]
    fn invalid_coordinates_are_rejected() {
        // h3o validates finite coordinates; non-finite values must never index.
        assert!(H3Cells::from_lat_lon(f64::NAN, 0.0).is_err());
        assert!(H3Cells::from_lat_lon(0.0, f64::INFINITY).is_err());
    }
}
