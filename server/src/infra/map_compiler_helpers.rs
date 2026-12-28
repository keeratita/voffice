//! Pure navigation/config helpers extracted from `map_compiler.rs` so the
//! authoritative compiler stays inside the 2,200-line ratchet.

use std::collections::{HashSet, VecDeque};

use super::{facing_yaw, Region};

pub(super) struct NumberFinite;
impl NumberFinite {
    pub(super) fn check(v: f64) -> bool {
        v.is_finite()
    }
}

pub(super) fn matching_facing(s: &str) -> Option<f64> {
    facing_yaw(s)
}

pub(super) fn region_ids(regions: &[Region]) -> HashSet<String> {
    regions.iter().map(|r| r.id.clone()).collect()
}

pub(super) fn nav_component_stats(nx: usize, ny: usize, cells: &[u8]) -> (usize, usize) {
    let total_free = cells.iter().filter(|&&c| c == 0).count();
    let Some(first) = cells.iter().position(|&c| c == 0) else {
        return (0, 0);
    };
    let (_, _, reached) = flood_fill_with_total(nx, ny, cells, first);
    (total_free, reached)
}

pub(super) fn flood_fill(nx: usize, ny: usize, cells: &[u8], first: usize) -> HashSet<usize> {
    let (_, seen, _) = flood_fill_with_total(nx, ny, cells, first);
    seen_set(nx, cells.len(), &seen)
}

fn seen_set(_nx: usize, _len: usize, seen: &[bool]) -> HashSet<usize> {
    seen.iter()
        .enumerate()
        .filter_map(|(i, &s)| s.then_some(i))
        .collect()
}

fn flood_fill_with_total(
    nx: usize,
    ny: usize,
    cells: &[u8],
    first: usize,
) -> (usize, Vec<bool>, usize) {
    let mut seen = vec![false; nx * ny];
    let mut q = VecDeque::new();
    seen[first] = true;
    q.push_back(first);
    let mut reached = 0usize;
    while let Some(cur) = q.pop_front() {
        reached += 1;
        let gx = cur % nx;
        let gy = cur / nx;
        for (ox, oy) in [(1isize, 0isize), (-1, 0), (0, 1), (0, -1)] {
            let x2 = gx as isize + ox;
            let y2 = gy as isize + oy;
            if x2 < 0 || y2 < 0 || x2 >= nx as isize || y2 >= ny as isize {
                continue;
            }
            let ni = y2 as usize * nx + x2 as usize;
            if cells[ni] == 0 && !seen[ni] {
                seen[ni] = true;
                q.push_back(ni);
            }
        }
    }
    (reached, seen, reached)
}

/// Seat-route goal reachability mirroring the shared TS compiler's `findRoute`
/// goal-cell endpoint exemption: the exact stand point is already collision
/// checked, while its nav cell may be padded-blocked (e.g. chairs near a wall
/// clearance band). In the 8-direction A* a blocked goal may only be entered
/// from a reachable free cell if no corner is cut; that guarantees an
/// orthogonal free neighbour of the goal exists as well, so endpoint
/// reachability is equivalent to a reachable free goal cell or a reachable
/// free 4-neighbour of a blocked goal cell.
pub(super) fn seat_goal_cell_reachable(
    cells: &[u8],
    nx: usize,
    ny: usize,
    gx: usize,
    gy: usize,
    reached: Option<&HashSet<usize>>,
) -> bool {
    if gx >= nx || gy >= ny {
        return false;
    }
    let is_free = |x: usize, y: usize| cells[y * nx + x] == 0;
    let is_reached = |idx: usize| reached.is_none_or(|set| set.contains(&idx));
    if is_free(gx, gy) {
        return is_reached(gy * nx + gx);
    }
    for (ox, oy) in [(1isize, 0isize), (-1, 0), (0, 1), (0, -1)] {
        let x = gx as isize + ox;
        let y = gy as isize + oy;
        if x < 0 || y < 0 || x >= nx as isize || y >= ny as isize {
            continue;
        }
        let (ux, uy) = (x as usize, y as usize);
        if is_free(ux, uy) && is_reached(uy * nx + ux) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(rows: &[&str]) -> (usize, usize, Vec<u8>) {
        let ny = rows.len();
        let nx = rows[0].len();
        let mut cells = Vec::with_capacity(nx * ny);
        for row in rows {
            for ch in row.chars() {
                cells.push(if ch == '#' { 1 } else { 0 });
            }
        }
        (nx, ny, cells)
    }

    fn reached(cells: &[u8], nx: usize, first: usize) -> HashSet<usize> {
        flood_fill(nx, cells.len() / nx, cells, first)
    }

    #[test]
    fn seat_goal_cell_accepts_reachable_free_cell() {
        let (nx, ny, cells) = grid(&["...", "...", "..."]);
        let seen = reached(&cells, nx, 0);
        assert!(seat_goal_cell_reachable(&cells, nx, ny, 2, 2, Some(&seen)));
        let disconnected = HashSet::from([0]);
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            2,
            2,
            Some(&disconnected)
        ));
    }

    #[test]
    fn seat_goal_cell_exempts_blocked_stand_cell_next_to_reachable_cell() {
        // Free row 0 feeds free cells at column 0; the padded-blocked seat
        // stand cell (1,1) is directly beside reachable free cells (1,0) and
        // (0,1) and must pass endpoint reachability.
        let (nx, ny, cells) = grid(&["....", ".###", ".###", "####"]);
        let seen = reached(&cells, nx, 0);
        assert!(seat_goal_cell_reachable(&cells, nx, ny, 1, 1, Some(&seen)));
        // A reached cell diagonally across the corner alone does not qualify.
        let diagonal_only = HashSet::from([0]);
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            1,
            1,
            Some(&diagonal_only)
        ));
        // A blocked goal with no free orthogonal neighbour is not walkable.
        let (nx, ny, sealed) = grid(&["###", "###", "###"]);
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            1,
            1,
            Some(&HashSet::from([0]))
        ));
        assert!(!seat_goal_cell_reachable(
            &sealed,
            nx,
            ny,
            1,
            1,
            Some(&HashSet::from([0]))
        ));
        // Out-of-bounds goals are rejected.
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            nx,
            0,
            Some(&seen)
        ));
    }
}
