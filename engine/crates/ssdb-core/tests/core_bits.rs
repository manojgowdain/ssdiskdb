//! Compare bit operations against Node 0.5 and exercise the bitmap size limits.
mod common;

use ssdb_core::bits::BitFieldOp;
use ssdb_core::core::{Core, CoreError, CoreOptions, DatabaseLimits};
use ssdb_storage::MemStorage;

#[tokio::test]
async fn bits_match_node() {
    common::run_golden(include_str!("golden/core-bits.json")).await;
}

#[tokio::test]
async fn bit_offset_limits() {
    let core = Core::open(MemStorage::new(), Default::default())
        .await
        .unwrap();
    let max = DatabaseLimits::default().max_bit_offset;
    assert_eq!(core.setbit("edge", max - 1.0, 1.0).await.unwrap(), 0);
    assert_eq!(core.getbit("edge", max - 1.0).await.unwrap(), 1);
    assert!(matches!(
        core.setbit("edge", max, 1.0).await,
        Err(CoreError::Range(_))
    ));
    assert!(matches!(
        core.getbit("edge", 4_294_967_296.0).await,
        Err(CoreError::Range(_))
    ));

    let options = CoreOptions {
        limits: DatabaseLimits {
            max_bit_offset: 17.0,
        },
        ..Default::default()
    };
    let core = Core::open(MemStorage::new(), options).await.unwrap();
    assert_eq!(core.setbit("edge", 16.0, 1.0).await.unwrap(), 0);
    let ops = [
        BitFieldOp {
            operation: "SET",
            offset: 0.0,
            value: Some(1.0),
        },
        BitFieldOp {
            operation: "SET",
            offset: 17.0,
            value: Some(1.0),
        },
    ];
    assert!(matches!(
        core.bitfield("edge", &ops).await,
        Err(CoreError::Range(_))
    ));
    assert_eq!(core.getbit("edge", 0.0).await.unwrap(), 0);
    for max in [0.0, -1.0, 1.5, f64::NAN, f64::INFINITY, 4_294_967_297.0] {
        let opts = CoreOptions {
            limits: DatabaseLimits {
                max_bit_offset: max,
            },
            ..Default::default()
        };
        assert!(matches!(
            Core::open(MemStorage::new(), opts).await,
            Err(CoreError::Range(_))
        ));
    }
}
