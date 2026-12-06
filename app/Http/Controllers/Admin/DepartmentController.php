<?php

namespace App\Http\Controllers\Admin;

use App\Contracts\AuditTrailServiceInterface;
use App\Http\Controllers\Controller;
use App\Models\Department;
use App\Models\User;
use Illuminate\Http\Request;
use Inertia\Inertia;

/**
 * Offices (departments) are created and managed by the Administrator only. HR adds employees and assigns them to an
 * existing office on the employee form, but no longer creates or edits offices (Dec 2026).
 */
class DepartmentController extends Controller
{
    public function __construct(
        protected AuditTrailServiceInterface $auditTrailService
    ) {}

    public function index()
    {
        $departments = Department::with('head')->withCount('users')->orderBy('department_name', 'asc')->get();

        // The Department Head picker needs only a name and email: active accounts, plus any current head
        $currentHeads = Department::whereNotNull('head_id')->pluck('head_id');
        $users = User::where('is_active', true)
            ->orWhereIn('id', $currentHeads)
            ->orderBy('last_name')->orderBy('first_name')
            ->get(['id', 'first_name', 'middle_name', 'last_name', 'email'])
            ->map(fn (User $user) => ['id' => $user->id, 'name' => $user->name, 'email' => $user->email]);

        return Inertia::render('admin/departments/Index', [
            'dbDepartments' => $departments,
            'dbUsers' => $users,
        ]);
    }

    public function store(Request $request)
    {
        $validated = $request->validate([
            'department_name' => 'required|string|max:100|unique:departments',
            'code' => 'nullable|string|max:50',
            'description' => 'nullable|string',
            'head_id' => 'nullable|exists:users,id',
            'is_active' => 'required|boolean',
        ]);

        $department = Department::create($validated);

        $this->auditTrailService->logUserAction(
            action: 'Create Department',
            description: "Admin created department {$department->department_name}",
            actor: $request->user(),
            ipAddress: $request->ip()
        );

        return redirect()->back()->with('success', 'Department created successfully.');
    }

    public function update(Request $request, Department $department)
    {
        $validated = $request->validate([
            'department_name' => 'required|string|max:100|unique:departments,department_name,' . $department->department_id . ',department_id',
            'code' => 'nullable|string|max:50',
            'description' => 'nullable|string',
            'head_id' => 'nullable|exists:users,id',
            'is_active' => 'required|boolean',
        ]);

        $department->update($validated);

        $this->auditTrailService->logUserAction(
            action: 'Update Department',
            description: "Admin updated department details for {$department->department_name}",
            actor: $request->user(),
            ipAddress: $request->ip()
        );

        return redirect()->back()->with('success', 'Department updated successfully.');
    }

    /**
     * An office with documents is deactivated, never deleted: deleting it would erase its documents and their trail.
     * Only an unused office (no employees, no documents) is removed.
     */
    public function destroy(Request $request, Department $department)
    {
        if ($department->users()->count() > 0) {
            return redirect()->back()->withErrors(['error' => 'Cannot delete a department with assigned employees.']);
        }

        $deptName = $department->department_name;
        $id = $department->department_id;
        $hasRecords = \App\Models\Document::where('department_id', $id)
            ->orWhere('current_holder_department_id', $id)
            ->orWhere('destination_department_id', $id)
            ->exists()
            || \App\Models\RoutingSlip::where('target_department_id', $id)->orWhere('from_department_id', $id)->exists();
        if ($hasRecords) {
            $department->update(['is_active' => false]);
            $this->auditTrailService->logUserAction(
                action: 'Deactivate Department',
                description: "Admin deactivated department {$deptName}; its documents and history are kept.",
                actor: $request->user(),
                ipAddress: $request->ip()
            );

            return redirect()->back()->with('success', 'This office has documents on record, so it was deactivated instead of deleted.');
        }

        $department->delete();

        $this->auditTrailService->logUserAction(
            action: 'Delete Department',
            description: "Admin permanently deleted department {$deptName}",
            actor: $request->user(),
            ipAddress: $request->ip()
        );

        return redirect()->back()->with('success', 'Department deleted successfully.');
    }
}

