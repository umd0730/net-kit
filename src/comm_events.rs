//! 順序を保って画面へ通知し、混雑時はデータの通知だけを間引く。
use netkit_core::comm::Event;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc};

struct QueuedEvent {
    event: Event,
    _capacity: Option<OwnedSemaphorePermit>,
}

pub struct CommEvents {
    events: mpsc::UnboundedReceiver<QueuedEvent>,
    omitted: Arc<AtomicUsize>,
}

impl CommEvents {
    pub fn channel(capacity: usize) -> (impl Fn(Event) + Send + Sync + 'static, Self) {
        let (send, events) = mpsc::unbounded_channel();
        let capacity = Arc::new(Semaphore::new(capacity));
        let omitted = Arc::new(AtomicUsize::new(0));
        let count = omitted.clone();
        let send = move |event| {
            // 開始・終了や相手の出入りは、データ受信の混雑で失わない。
            let permit = if matches!(event, Event::Data { .. }) {
                match capacity.clone().try_acquire_owned() {
                    Ok(permit) => Some(permit),
                    Err(_) => {
                        count.fetch_add(1, Ordering::Relaxed);
                        return;
                    }
                }
            } else {
                None
            };
            let _ = send.send(QueuedEvent {
                event,
                _capacity: permit,
            });
        };
        (send, Self { events, omitted })
    }

    pub async fn recv(&mut self) -> Option<Event> {
        self.events.recv().await.map(|queued| queued.event)
    }

    pub fn try_recv(&mut self) -> Option<Event> {
        self.events.try_recv().ok().map(|queued| queued.event)
    }

    pub fn omitted(&self) -> usize {
        self.omitted.load(Ordering::Relaxed)
    }
}

#[cfg(test)]
mod tests {
    use super::CommEvents;
    use netkit_core::comm::Event;

    fn data() -> Event {
        Event::Data {
            id: 1,
            at: 0,
            peer: "peer".into(),
            sent: false,
            hex: "ff".into(),
        }
    }

    #[test]
    fn full_data_queue_keeps_lifecycle_events_in_order() {
        let (send, mut events) = CommEvents::channel(1);
        send(Event::Opened {
            id: 1,
            at: 0,
            local: "local".into(),
        });
        send(data());
        send(data());
        send(Event::Left {
            id: 1,
            at: 0,
            peer: "peer".into(),
            message: None,
        });
        send(Event::Closed {
            id: 1,
            at: 0,
            message: None,
        });
        send(Event::Opened {
            id: 2,
            at: 0,
            local: "local".into(),
        });

        assert!(matches!(
            events.try_recv(),
            Some(Event::Opened { id: 1, .. })
        ));
        assert_eq!(events.try_recv(), Some(data()));
        assert!(matches!(events.try_recv(), Some(Event::Left { id: 1, .. })));
        assert!(matches!(
            events.try_recv(),
            Some(Event::Closed { id: 1, .. })
        ));
        assert!(matches!(
            events.try_recv(),
            Some(Event::Opened { id: 2, .. })
        ));
        assert_eq!(events.omitted(), 1);
        assert!(events.try_recv().is_none());

        send(data());
        assert_eq!(events.try_recv(), Some(data()));
    }
}
