//! Transforms for placing markers: position, rotation (quaternion x, y, z, w) and scale, composed down a chain
//! of prefabs to world space.

use serde::Deserialize;

/// Position, rotation and scale.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transform {
    pub p: [f64; 3],
    pub q: [f64; 4],
    pub s: [f64; 3],
}

impl Default for Transform {
    fn default() -> Self {
        Transform::IDENTITY
    }
}

impl Transform {
    pub const IDENTITY: Transform = Transform {
        p: [0.0; 3],
        q: [0.0, 0.0, 0.0, 1.0],
        s: [1.0; 3],
    };

    /// `local` placed inside `self`: the local position is scaled by our scale, rotated by our rotation and
    /// moved by our position; rotations multiply and scales multiply.
    pub fn compose(&self, local: &Transform) -> Transform {
        let lp = [
            local.p[0] * self.s[0],
            local.p[1] * self.s[1],
            local.p[2] * self.s[2],
        ];
        let off = qrot(self.q, lp);
        Transform {
            p: [self.p[0] + off[0], self.p[1] + off[1], self.p[2] + off[2]],
            q: qmul(self.q, local.q),
            s: [
                self.s[0] * local.s[0],
                self.s[1] * local.s[1],
                self.s[2] * local.s[2],
            ],
        }
    }
}

/// Hamilton product `a * b`.
pub fn qmul(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    let [ax, ay, az, aw] = a;
    let [bx, by, bz, bw] = b;
    [
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ]
}

/// Rotates `v` by the unit quaternion `q`.
pub fn qrot(q: [f64; 4], v: [f64; 3]) -> [f64; 3] {
    let [x, y, z, w] = q;
    let [vx, vy, vz] = v;
    let (tx, ty, tz) = (
        2.0 * (y * vz - z * vy),
        2.0 * (z * vx - x * vz),
        2.0 * (x * vy - y * vx),
    );
    [
        vx + w * tx + y * tz - z * ty,
        vy + w * ty + z * tx - x * tz,
        vz + w * tz + x * ty - y * tx,
    ]
}

/// `{x, y, z}` as written in the export.
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq)]
pub struct V3 {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub z: f64,
}

/// `{x, y, z, w}` as written in the export (a missing `w` reads as 1).
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
pub struct Quat {
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
    #[serde(default)]
    pub z: f64,
    #[serde(default = "one")]
    pub w: f64,
}

fn one() -> f64 {
    1.0
}

impl Default for Quat {
    fn default() -> Self {
        Quat {
            x: 0.0,
            y: 0.0,
            z: 0.0,
            w: 1.0,
        }
    }
}

/// A `PRTransform` (`q` and `wp`).
#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq)]
pub struct PrTransform {
    #[serde(default)]
    pub q: Quat,
    #[serde(default)]
    pub wp: V3,
}

impl PrTransform {
    /// With an optional scale (`vecScale`).
    pub fn to_transform(self, scale: Option<V3>) -> Transform {
        let s = scale.unwrap_or(V3 {
            x: 1.0,
            y: 1.0,
            z: 1.0,
        });
        Transform {
            p: [self.wp.x, self.wp.y, self.wp.z],
            q: [self.q.x, self.q.y, self.q.z, self.q.w],
            s: [s.x, s.y, s.z],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: [f64; 3], b: [f64; 3]) -> bool {
        a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-9)
    }

    #[test]
    fn rotation_about_z() {
        // 90° about z: x → y
        let h = std::f64::consts::FRAC_1_SQRT_2;
        let q = [0.0, 0.0, h, h];
        assert!(close(qrot(q, [1.0, 0.0, 0.0]), [0.0, 1.0, 0.0]));
        // twice is 180°
        let q2 = qmul(q, q);
        assert!(close(qrot(q2, [1.0, 0.0, 0.0]), [-1.0, 0.0, 0.0]));
    }

    #[test]
    fn composes_prefab_chains() {
        // the CutthroatsEscape portal from the plan: chunk + prefab + marker = the global marker position
        let chunk = Transform {
            p: [-1248.0, 384.0, 0.0],
            ..Transform::IDENTITY
        };
        let prefab = Transform {
            p: [7.325, 40.356, 69.11],
            ..Transform::IDENTITY
        };
        let w = chunk.compose(&prefab).compose(&Transform::IDENTITY);
        assert!(close(w.p, [-1240.675, 424.356, 69.11]));
        // a rotated, scaled parent
        let h = std::f64::consts::FRAC_1_SQRT_2;
        let parent = Transform {
            p: [10.0, 0.0, 0.0],
            q: [0.0, 0.0, h, h],
            s: [2.0, 2.0, 2.0],
        };
        let child = Transform {
            p: [1.0, 0.0, 0.0],
            s: [3.0, 1.0, 1.0],
            ..Transform::IDENTITY
        };
        let w = parent.compose(&child);
        assert!(close(w.p, [10.0, 2.0, 0.0]));
        assert_eq!(w.s, [6.0, 2.0, 2.0]);
        assert!(close(qrot(w.q, [1.0, 0.0, 0.0]), [0.0, 1.0, 0.0]));
    }

    #[test]
    fn reads_export_transforms() {
        let t: PrTransform =
            serde_json::from_str(r#"{"q":{"x":0,"y":0,"z":1},"wp":{"x":1,"y":2,"z":3}}"#).unwrap();
        let x = t.to_transform(None);
        assert_eq!(x.q, [0.0, 0.0, 1.0, 1.0]);
        assert_eq!(x.p, [1.0, 2.0, 3.0]);
        assert_eq!(x.s, [1.0; 3]);
    }
}
