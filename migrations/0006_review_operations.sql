CREATE TABLE review_operations (
  user_id TEXT NOT NULL,
  client_operation_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  rating INTEGER NOT NULL,
  due INTEGER NOT NULL,
  claim_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, client_operation_id)
);
CREATE INDEX idx_review_operations_user_card ON review_operations(user_id, card_id);
