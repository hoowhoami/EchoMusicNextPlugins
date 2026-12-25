// SPDX-License-Identifier: GPL-3.0-only
//! One bounded SSDP round per device-list refresh, shared by all speakers.
//! A reply can confirm freshness but can never identify a speaker by itself.
use crate::arp::{read_arp_entries, ArpEntry};
use if_addrs::IfAddr;
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, UdpSocket},
    time::Duration,
};

fn mac(value: &str) -> Option<String> {
    let key: String = value.chars().filter(|c| c.is_ascii_hexdigit()).collect();
    let key = key.to_ascii_lowercase();
    (key.len() == 12 && key != "000000000000" && key != "ffffffffffff").then_some(key)
}

type Network = (Ipv4Addr, Ipv4Addr);

#[derive(Default)]
pub struct Neighbors {
    nets: Vec<Network>,
    replies: HashSet<Ipv4Addr>,
    entries: Vec<ArpEntry>,
}
impl Neighbors {
    pub fn address(&self, value: &str) -> &str {
        let Some(key) = mac(value) else { return "" };
        self.entries
            .iter()
            .filter_map(|entry| {
                let ip: Ipv4Addr = entry.ip.parse().ok()?;
                let local = ip.is_private()
                    && self.nets.iter().any(|&(addr, mask)| {
                        addr != ip
                            && (u32::from(addr) & u32::from(mask))
                                == (u32::from(ip) & u32::from(mask))
                    });
                (local && mac(&entry.mac).as_ref() == Some(&key))
                    .then(|| (self.replies.contains(&ip), entry.ip.as_str()))
            })
            .max_by_key(|(responded, _)| *responded)
            .map_or("", |(_, ip)| ip)
    }
}

fn probe(ip: Ipv4Addr) -> std::io::Result<UdpSocket> {
    let socket = UdpSocket::bind((ip, 0))?;
    socket2::SockRef::from(&socket).set_multicast_if_v4(&ip)?;
    socket.set_nonblocking(true)?;
    for target in ["upnp:rootdevice", "ssdp:all"] {
        let packet = format!("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: {target}\r\n\r\n");
        socket.send_to(packet.as_bytes(), (Ipv4Addr::new(239, 255, 255, 250), 1900))?;
    }
    Ok(socket)
}

pub async fn discover<'a>(mut devices: impl Iterator<Item = &'a str>) -> Neighbors {
    let mut result = Neighbors::default();
    if !devices.any(|id| mac(id).is_some()) {
        return result;
    }
    for iface in if_addrs::get_if_addrs().unwrap_or_default() {
        let IfAddr::V4(addr) = iface.addr else {
            continue;
        };
        let name = iface.name.to_ascii_lowercase();
        if !addr.ip.is_private()
            || addr.netmask.is_unspecified()
            || [
                "utun",
                "tun",
                "tap",
                "docker",
                "veth",
                "vmnet",
                "virbr",
                "vbox",
                "vpn",
                "tailscale",
                "zerotier",
                "wsl",
                "hyper-v",
                "vmware",
                "virtualbox",
            ]
            .iter()
            .any(|part| name.contains(part))
        {
            continue;
        }
        result.nets.push((addr.ip, addr.netmask));
    }
    if result.nets.is_empty() {
        return result;
    }
    let sockets: Vec<_> = result
        .nets
        .iter()
        .filter_map(|(ip, _)| probe(*ip).ok())
        .collect();
    if !sockets.is_empty() {
        tokio::time::sleep(Duration::from_millis(800)).await;
        for socket in sockets {
            let mut buf = [0; 2048];
            for _ in 0..64 {
                let Ok((_, from)) = socket.recv_from(&mut buf) else {
                    break;
                };
                if let IpAddr::V4(ip) = from.ip() {
                    result.replies.insert(ip);
                }
            }
        }
    }
    result.entries = read_arp_entries();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn require_real_mac_on_local_network_and_prefer_responsive_address() {
        let row = |ip: &str| ArpEntry {
            ip: ip.into(),
            mac: "AA:10:22:33:44:55".into(),
        };
        let mut n = Neighbors {
            nets: vec![(
                "192.168.2.1".parse().unwrap(),
                "255.255.255.0".parse().unwrap(),
            )],
            replies: HashSet::new(),
            entries: vec![
                row("10.0.0.2"),
                row("192.168.2.1"),
                row("192.168.3.2"),
                row("8.8.8.8"),
            ],
        };
        let device = "aa-10-22-33-44-55";
        assert_eq!(n.address(device), "");
        n.entries.push(row("192.168.2.23"));
        assert_eq!(n.address(device), "192.168.2.23");
        n.entries.push(row("192.168.2.32"));
        n.replies.insert("192.168.2.23".parse().unwrap());
        assert_eq!(n.address(device), "192.168.2.23");
        assert_eq!(n.address("aa1022334400"), "");
        assert!(mac("000000000000").is_none() && mac("ff:ff:ff:ff:ff:ff").is_none());
    }
}
