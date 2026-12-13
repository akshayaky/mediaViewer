use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;
use tokio::{net::TcpListener, sync::Mutex, task::JoinHandle};

/// Wait for connections on Tauri's runtime. Only accepted sockets need a
/// blocking worker for the existing HTTP bridge.
#[derive(Default)]
pub struct Listener(Mutex<Option<(u16, JoinHandle<()>)>>);

impl Listener {
    pub async fn start(
        &self,
        ip: Ipv4Addr,
        preferred_port: u16,
        dispatch: impl Fn(TcpStream, SocketAddr) + Send + 'static,
    ) -> Result<u16, String> {
        let mut task = self.0.lock().await;
        if let Some((port, handle)) = task.as_ref() {
            if !handle.is_finished() {
                return Ok(*port);
            }
        }
        let listener = match TcpListener::bind((ip, preferred_port)).await {
            Ok(listener) => listener,
            Err(_) => TcpListener::bind((ip, 0))
                .await
                .map_err(|e| format!("Failed to bind listener on {ip}: {e}"))?,
        };
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let handle = tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, addr)) => {
                        if let Ok(stream) = stream.into_std() {
                            dispatch(stream, addr);
                        }
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
                }
            }
        });
        *task = Some((port, handle));
        Ok(port)
    }

    pub async fn stop(&self) {
        let mut task = self.0.lock().await;
        if let Some((_, handle)) = task.take() {
            handle.abort();
            // Release the socket before another start can bind the same port.
            let _ = handle.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_once_and_releases_port_on_stop() {
        tauri::async_runtime::block_on(async {
            let server = Listener::default();
            let ip = Ipv4Addr::LOCALHOST;
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            let port = server
                .start(ip, 0, move |_, _| tx.send(()).unwrap())
                .await
                .unwrap();
            assert_eq!(server.start(ip, 0, |_, _| panic!()).await.unwrap(), port);
            let _client = tokio::net::TcpStream::connect((ip, port)).await.unwrap();
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(3), rx.recv())
                    .await
                    .unwrap(),
                Some(())
            );
            server.stop().await;
            assert_eq!(rx.recv().await, None);
            assert_eq!(server.start(ip, port, |_, _| {}).await.unwrap(), port);
            server.stop().await;
        });
    }
}
