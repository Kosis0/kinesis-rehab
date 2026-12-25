//! Anatomically-constrained rigid-bone Inverse Kinematics (IK) solver.
//!
//! Locks subject-specific segment lengths from neutral calibration frames,
//! blends low-visibility occluded landmarks with a cosine recovery ramp,
//! runs visibility-weighted 3-iteration FABRIK on limbs, enforces exact rigid
//! bone-length preservation (`< 1e-4 m`), clamps signed physiological joint
//! hinge limits (preventing anterior knee / posterior elbow hyperextension),
//! and outputs a torso-local [`BodyFrame`] + [`AnatomicalJointAngles`].

pub mod skeleton;
pub mod solver;

pub use skeleton::{
    AnatomicalJointAngles, AnatomicalLimits, BodyFrame, Landmark3D, PoseLandmarkId, SegmentLengths,
};
pub use solver::{IkError, IkResult, IkSolver};

/// Serde adapter for fixed-size arrays of length 33 (exceeding serde's built-in 32 limit).
pub mod serde_array_33 {
    use serde::de::{Error, SeqAccess, Visitor};
    use serde::ser::SerializeTuple;
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    use std::fmt;
    use std::marker::PhantomData;

    pub fn serialize<S, T>(arr: &[T; 33], serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
        T: Serialize,
    {
        let mut tup = serializer.serialize_tuple(33)?;
        for item in arr {
            tup.serialize_element(item)?;
        }
        tup.end()
    }

    pub fn deserialize<'de, D, T>(deserializer: D) -> Result<[T; 33], D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        struct ArrayVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ArrayVisitor<T> {
            type Value = [T; 33];

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "an array of exactly 33 elements")
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
            where
                A: SeqAccess<'de>,
            {
                let mut vec = Vec::with_capacity(33);
                for i in 0..33 {
                    let elem = seq
                        .next_element()?
                        .ok_or_else(|| Error::invalid_length(i, &self))?;
                    vec.push(elem);
                }
                vec.try_into()
                    .map_err(|_| Error::custom("expected exactly 33 elements"))
            }
        }

        deserializer.deserialize_tuple(33, ArrayVisitor(PhantomData))
    }
}
