//! Blocks every network operation of one user. Needs an administrator.
use crate::util::*;
use std::{mem::zeroed, ptr};
use windows_sys::{
    Win32::{Foundation::HANDLE, NetworkManagement::WindowsFilteringPlatform::*, System::Rpc::RPC_C_AUTHN_WINNT},
    core::GUID,
};

const LAYERS: [GUID; 8] = [
    FWPM_LAYER_ALE_AUTH_CONNECT_V4,
    FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
    FWPM_LAYER_ALE_AUTH_LISTEN_V4,
    FWPM_LAYER_ALE_AUTH_LISTEN_V6,
    FWPM_LAYER_ALE_RESOURCE_ASSIGNMENT_V4,
    FWPM_LAYER_ALE_RESOURCE_ASSIGNMENT_V6,
];
const fn key(n: u8) -> GUID {
    GUID { data1: 0x686e_7472, data2: 0x6961, data3: 0x6c00, data4: [0, 0, 0, 0, 0, 0, 0, n] }
}

fn check(code: u32) -> Res {
    if code == 0 { Ok(()) } else { Err(code) }
}
pub fn open() -> Res<HANDLE> {
    let mut engine = ptr::null_mut();
    unsafe {
        check(FwpmEngineOpen0(ptr::null(), RPC_C_AUTHN_WINNT, ptr::null(), ptr::null(), &mut engine))?;
    }
    Ok(engine)
}
/// `also`: more access entries, for the tokens that a thread of the child can take.
pub fn add(user: &str, also: &str) -> Res {
    let engine = open()?;
    let name = wide("Home Node jail trial").leak().as_mut_ptr();
    let (sd, size) = descriptor(&format!("D:(A;;CC;;;{}){also}", account_sid(user)?))?;
    let mut blob = FWP_BYTE_BLOB { size, data: sd.cast() };
    unsafe {
        let mut sub: FWPM_SUBLAYER0 = zeroed();
        sub.subLayerKey = key(0xff);
        sub.displayData.name = name;
        sub.flags = FWPM_SUBLAYER_FLAG_PERSISTENT;
        sub.weight = u16::MAX;
        check(FwpmSubLayerAdd0(engine, &sub, ptr::null_mut()))?;
        for (n, layer) in LAYERS.into_iter().enumerate() {
            let mut condition: FWPM_FILTER_CONDITION0 = zeroed();
            condition.fieldKey = FWPM_CONDITION_ALE_USER_ID;
            condition.matchType = FWP_MATCH_EQUAL;
            condition.conditionValue.r#type = FWP_SECURITY_DESCRIPTOR_TYPE;
            condition.conditionValue.Anonymous.sd = &mut blob;
            let mut filter: FWPM_FILTER0 = zeroed();
            filter.filterKey = key(n as u8);
            filter.displayData.name = name;
            filter.flags = FWPM_FILTER_FLAG_PERSISTENT;
            filter.layerKey = layer;
            filter.subLayerKey = key(0xff);
            filter.weight.r#type = FWP_EMPTY;
            filter.numFilterConditions = 1;
            filter.filterCondition = &mut condition;
            filter.action.r#type = FWP_ACTION_BLOCK;
            let code = FwpmFilterAdd0(engine, &filter, ptr::null_mut(), ptr::null_mut());
            println!("filter {n}: {code:#x}");
            check(code)?;
        }
    }
    Ok(())
}
pub fn remove() -> Res {
    let engine = open()?;
    unsafe {
        for n in 0..LAYERS.len() {
            check(FwpmFilterDeleteByKey0(engine, &key(n as u8)))?;
        }
        check(FwpmSubLayerDeleteByKey0(engine, &key(0xff)))
    }
}
