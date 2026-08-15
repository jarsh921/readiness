use app::add;

#[test]
fn integration_add() {
    assert_eq!(add(1, 1), 2);
}
